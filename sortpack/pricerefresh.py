# -*- coding: utf-8 -*-
"""
Keep BrickStore's price guide fresh without a person: ask BrickStore itself, through the
local MCP server it embeds (Settings > AI > "Enable MCP server"), for the prices of the
lots we care about. BrickStore does the downloading and writes its own cache, so the rest
of the project keeps reading priceguide_cache.sqlite exactly as before.

How a price gets refreshed (BrickStore 2026.9.1, src/bricklink/priceguide.cpp + mcpapi.cpp):
  - catalog_price_guide loads each guide from disk.
  - A guide with no row is downloaded while the call waits.
  - A guide older than BrickStore's "Price Guides, if older than" interval (14 days by
    default) is returned as is, and downloaded in the BACKGROUND. So the answer proves
    nothing: only `pg.updated` advancing in the cache proves a price came back.
  - A guide already in memory is not retried after a failed download. A freshly started
    BrickStore avoids that, which is why the nightly task starts its own.

BrickLink accepts up to 500 lots per request. BrickStore logs failures but the tool does
not report them, so a batch whose dates do not move is treated as failed, and two in a row
stop the run: BrickLink is probably down (it redirects to a maintenance page when it is).

Workflow:  python value.py refresh-prices            # what the nightly task runs
           python value.py refresh-prices --dry-run  # what would be asked, nothing sent
"""

import json
import os
import sqlite3
import subprocess
import time
import urllib.error
import urllib.request

from . import config
from .catalogdb import CatalogDB
from .history import HistoryDB

DAY_MS = 86400000


class ServerUnavailable(Exception):
    """BrickStore's MCP server does not answer."""


class Client:
    """Minimal JSON-RPC client: BrickStore answers POST / on 127.0.0.1 only."""

    def __init__(self, port=None):
        self.url = f"http://127.0.0.1:{port or config.BRICKSTORE_MCP_PORT}/"
        self._opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        self._id = 0

    def rpc(self, method, params=None, timeout=120):
        self._id += 1
        body = {"jsonrpc": "2.0", "id": self._id, "method": method}
        if params is not None:
            body["params"] = params
        req = urllib.request.Request(self.url, json.dumps(body).encode("utf-8"),
                                     {"Content-Type": "application/json"}, method="POST")
        try:
            with self._opener.open(req, timeout=timeout) as resp:
                reply = json.loads(resp.read().decode("utf-8"))
        except (urllib.error.URLError, OSError) as e:
            raise ServerUnavailable(str(e))
        if "error" in reply:
            raise ServerUnavailable(str(reply["error"])[:200])
        return reply["result"]

    def alive(self):
        try:
            self.rpc("initialize", {"protocolVersion": "2025-03-26", "capabilities": {},
                                    "clientInfo": {"name": "mljq", "version": "1"}},
                     timeout=3)
            return True
        except ServerUnavailable:
            return False

    def price_guide(self, items):
        result = self.rpc("tools/call", {"name": "catalog_price_guide",
                                         "arguments": {"items": items}})
        if result.get("isError"):
            raise ServerUnavailable(result["content"][0]["text"][:200])
        return json.loads(result["content"][0]["text"])["results"]


def start_brickstore(client, log=print):
    """Start BrickStore minimised and wait for its server. Returns the process."""
    if not os.path.exists(config.BRICKSTORE_EXE):
        raise ServerUnavailable(f"BrickStore introuvable : {config.BRICKSTORE_EXE}")
    info = subprocess.STARTUPINFO()
    info.dwFlags |= subprocess.STARTF_USESHOWWINDOW
    info.wShowWindow = 7                                # SW_SHOWMINNOACTIVE
    proc = subprocess.Popen([config.BRICKSTORE_EXE], startupinfo=info)
    log("BrickStore démarré, en attente de son serveur…")
    deadline = time.time() + config.PRICE_REFRESH_START_TIMEOUT
    while time.time() < deadline:
        if client.alive():
            return proc
        if proc.poll() is not None:
            break
        time.sleep(2)
    stop_brickstore(proc)
    raise ServerUnavailable(
        "BrickStore tourne mais son serveur MCP ne répond pas. Cochez « Enable MCP server » "
        f"dans ses réglages, port {config.BRICKSTORE_MCP_PORT}.")


def stop_brickstore(proc):
    """Close the window we opened. Ask first, so BrickStore can flush its cache."""
    if proc is None or proc.poll() is not None:
        return
    subprocess.run(["taskkill", "/PID", str(proc.pid)], capture_output=True)
    try:
        proc.wait(20)
    except subprocess.TimeoutExpired:
        proc.kill()


def read_updated(path=None):
    """{cache key: last download, in epoch ms} straight from BrickStore's cache."""
    path = path or config.BRICKSTORE_PRICEGUIDE
    conn = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    try:
        return dict(conn.execute("SELECT id, updated FROM pg"))
    finally:
        conn.close()


def feed_lots(cat, hist):
    """(lots, ranked_keys): every lot of the current feed by price key, and those keys in
    the order of the latest buy list, so what we are about to buy is refreshed first."""
    lots, ranked = {}, []
    ranked_sets = [row[1] for row in hist.latest_buy_list()]
    feed_sets = sorted({row[0] for row in hist.latest_feed()})
    for s in ranked_sets + feed_sets:
        s = str(s)
        if not cat.has_set(s):
            continue
        for part in cat.inventory(s):
            key = part.price_key()
            if key not in lots:
                lots[key] = part
                if s in ranked_sets:
                    ranked.append(key)
    return lots, ranked


def plan(lots, ranked, updated, now_ms, min_age_days, limit):
    """Keys to refresh, most useful first: lots of ranked sets, then lots with no price,
    then the oldest. Anything younger than min_age_days is left alone, since BrickStore
    would not download it anyway."""
    cutoff = now_ms - min_age_days * DAY_MS

    def due(k):
        return k not in updated or (updated[k] or 0) < cutoff

    first = [k for k in ranked if due(k)]
    seen = set(first)
    absent = [k for k in lots if k not in seen and k not in updated]
    seen.update(absent)
    oldest = sorted((k for k in lots if k not in seen and due(k)), key=lambda k: updated[k])
    return (first + absent + oldest)[:limit]


def to_item(part):
    """The tool's item shape. `color` is ignored for types that have none."""
    return {"item_id": part.item_id, "item_type": part.item_type, "color": part.color_name}


def refresh_batch(client, batch, lots, cache_path=None, log=print):
    """Ask for one batch, then wait for the cache's dates to move. Returns how many lots
    came back. Stops waiting once nothing has moved for PRICE_REFRESH_STALL seconds."""
    before = read_updated(cache_path)
    results = client.price_guide([to_item(lots[k]) for k in batch])
    bad = [r for r in results if r.get("error") and "still fetching" not in r["error"]]
    if bad:
        log(f"  {len(bad)} lot(s) refusé(s), ex. {bad[0]['error'][:90]}")
    wanted = len(batch) - len(bad)
    done, last_change = 0, time.time()
    while done < wanted and time.time() - last_change < config.PRICE_REFRESH_STALL:
        time.sleep(1)
        now = read_updated(cache_path)
        n = sum(1 for k in batch if k in now and now[k] != before.get(k))
        if n != done:
            done, last_change = n, time.time()
    return done


def run(dry_run=False, max_lots=None, log=print):
    """One refresh pass. Returns a summary dict; `ok` is False if BrickLink never answered."""
    cat = CatalogDB()
    hist = HistoryDB()
    try:
        lots, ranked = feed_lots(cat, hist)
    finally:
        hist.close()
    limit = config.PRICE_REFRESH_MAX_LOTS if max_lots is None else max_lots
    updated = read_updated()
    now_ms = int(time.time() * 1000)
    keys = plan(lots, ranked, updated, now_ms, config.PRICE_REFRESH_MIN_AGE_DAYS, limit)
    summary = {"feed_lots": len(lots), "planned": len(keys), "refreshed": 0, "ok": True}
    log(f"{len(lots)} lots dans le feed, {len(keys)} à rafraîchir cette passe.")
    if dry_run or not keys:
        return summary

    client = Client()
    proc = None if client.alive() else start_brickstore(client, log=log)
    try:
        failures = 0
        size = config.PRICE_REFRESH_BATCH
        for i in range(0, len(keys), size):
            batch = keys[i:i + size]
            t0 = time.time()
            n = refresh_batch(client, batch, lots, log=log)
            summary["refreshed"] += n
            log(f"  lots {i + 1}-{i + len(batch)} : {n} rafraîchis "
                f"en {time.time() - t0:.0f} s.")
            failures = failures + 1 if n == 0 else 0
            if failures >= 2:
                summary["ok"] = False
                log("  ⚠ Deux lots de suite sans réponse : arrêt (BrickLink en panne ?).")
                break
    finally:
        stop_brickstore(proc)
    log(f"{summary['refreshed']} prix rafraîchis sur {len(keys)} demandés.")
    return summary
