"""Factures mensuelles CFB / UFB — le côté PC.

Les factures sont produites par Apps Script (appscript/SortPack_invoices.gs) : il lit les
rapports dans Gmail, prend le taux Banque du Canada du 1er −1 %, fait les PDF et les envoie
en un seul courriel. Tout se fait seul le 1er du mois, PC éteint ou non.

Ce module sert à REFAIRE un mois — typiquement avec le taux que Manon envoie. On dépose
une demande dans _app/factures_demande.json ; le déclencheur (aux 10 minutes) la traite et
écrit le résultat dans _app/factures_etat.json.
"""

import datetime as _dt
import json
import os
import uuid

from . import config

REQUEST_FILE = "factures_demande.json"
STATUS_FILE = "factures_etat.json"
VENDORS = ("Bino", "MLJQ")


def previous_month(today=None):
    d = (today or _dt.date.today()).replace(day=1) - _dt.timedelta(days=1)
    return d.strftime("%Y-%m")


def request(ym, rate=None, vendors=VENDORS, issue_date=None):
    """Dépose une demande et retourne son id. rate=None → taux Banque du Canada −1 %."""
    if len(ym) != 7 or ym[4] != "-":
        raise ValueError(f"Mois invalide : {ym!r} (attendu AAAA-MM)")
    req = {"id": uuid.uuid4().hex[:12], "ym": ym,
           "vendors": list(vendors),
           "requestedAt": _dt.datetime.now().isoformat(timespec="seconds")}
    if rate:
        req["rate"] = float(rate)
    if issue_date:
        req["issueDate"] = issue_date
    path = config.state_path(REQUEST_FILE)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(req, f, ensure_ascii=False, indent=2)
    os.replace(tmp, path)
    return req["id"]


def status():
    """Le dernier factures_etat.json écrit par Apps Script ({} s'il n'existe pas)."""
    try:
        with open(config.state_path(STATUS_FILE), encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return {}


def describe_month(st, ym):
    """Une ligne lisible sur l'envoi d'un mois, ou '' s'il n'a jamais été envoyé."""
    m = (st.get("months") or {}).get(ym)
    if not m:
        return ""
    rate = m.get("rate") or {}
    parts = [f"{i['number']} : {i['total']:.2f} $" for i in m.get("invoices", [])]
    line = f"Envoyé le {m.get('sentAt', '')[:16].replace('T', ' ')} UTC — " + (", ".join(parts) or "aucune facture")
    if rate.get("rate"):
        line += f" · taux {rate['rate']}"
    return line
