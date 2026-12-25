# -*- coding: utf-8 -*-
"""
La COPIE EN LIGNE de l'état du PC (Firestore), que la nouvelle app lit en direct.

Étape 1 de la migration : le PC publie, l'app regarde. Rien n'est lu d'ici en retour, et
l'app Apps Script continue de vivre sur les JSON de Drive, inchangée.

Un document par fichier d'état, `pc/<nom>` = {json, updated}. Le contenu voyage en TEXTE :
Firestore refuse les listes de listes, et ces fichiers n'appartiennent qu'au PC — personne
n'a besoin d'en modifier un champ en ligne. Ce que le téléphone devra ÉCRIRE (phases, sacs
cochés, envois) aura ses propres documents à l'étape 2.

Réglages, par machine et HORS du projet (il est sur Drive, une clé n'y a pas sa place) :
    ~/.mljq/firebase-key.json   la clé du compte de service
    ~/.mljq/published.json      l'empreinte de ce qui est déjà en ligne
Sans la clé ou sans la bibliothèque, tout ceci est un no-op.

    python -m sortpack.cloud            # publier maintenant
    python -m sortpack.cloud --force    # tout republier
"""

import os
import re
import json
import time
import hashlib

from . import config

COLLECTION = "pc"
# Seulement ce que l'app affiche. Le reste de _app est de la machinerie du PC.
_FILES = re.compile(r"^(sort_index|set_status|batches|sort_commands|dashboard|catsessions"
                    r"|restants_[\w-]+|catalogue_[\w-]+)\.json$")
MAX_BYTES = 1000000             # un document Firestore plafonne à 1 Mio
REFRESH_SECONDS = 600           # `generated` seul a bougé : on ne republie qu'aux 10 min
TIMEOUT = 10                    # sans relance : réseau coupé, la passe suivante reprendra


def home():
    return os.environ.get("MLJQ_HOME") or os.path.join(os.path.expanduser("~"), ".mljq")


def key_path():
    return os.path.join(home(), "firebase-key.json")


def enabled():
    return bool(os.environ.get("FIRESTORE_EMULATOR_HOST")) or os.path.exists(key_path())


def _client():
    from google.cloud import firestore       # tardif : grpc est lent à charger
    if os.environ.get("FIRESTORE_EMULATOR_HOST"):
        from google.auth.credentials import AnonymousCredentials
        return firestore.Client(project=os.environ.get("MLJQ_PROJECT", "demo-mljq"),
                                credentials=AnonymousCredentials())
    return firestore.Client.from_service_account_json(key_path())


def _read_cache():
    try:
        with open(os.path.join(home(), "published.json"), encoding="utf-8") as f:
            d = json.load(f)
        return d if isinstance(d, dict) else {}
    except (OSError, ValueError):
        return {}


def _write_cache(cache):
    os.makedirs(home(), exist_ok=True)
    path = os.path.join(home(), "published.json")
    with open(path + ".tmp", "w", encoding="utf-8") as f:
        json.dump(cache, f)
    os.replace(path + ".tmp", path)


def _fingerprint(data):
    """L'empreinte du contenu SANS son heure : l'index est réécrit chaque minute, et seule
    `generated` y change la plupart du temps."""
    if isinstance(data, dict):
        data = {k: v for k, v in data.items() if k != "generated"}
    raw = json.dumps(data, ensure_ascii=False, sort_keys=True)
    return hashlib.sha1(raw.encode("utf-8")).hexdigest()


def publish(log=print, force=False, folder=None, client=None):
    """Met en ligne ce qui a changé. Rend (publiés, retirés)."""
    if client is None and not enabled():
        return 0, 0
    folder = folder or config.STATE_DIR
    names = [n for n in os.listdir(folder) if _FILES.match(n)]
    cache = {} if force else _read_cache()
    now = time.time()
    todo = []
    for n in sorted(names):
        try:
            with open(os.path.join(folder, n), encoding="utf-8") as f:
                data = json.load(f)
        except (OSError, ValueError):
            continue                # Drive est en train de l'écrire : au prochain passage
        doc = n[:-len(".json")]
        fp = _fingerprint(data)
        old = cache.get(doc) or {}
        if old.get("fp") == fp and now - old.get("at", 0) < REFRESH_SECONDS:
            continue
        # Identique et sans heure à rafraîchir : rien à dire, même après dix minutes.
        if old.get("fp") == fp and not (isinstance(data, dict) and "generated" in data):
            continue
        text = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
        if len(text.encode("utf-8")) > MAX_BYTES:
            log(f"  ⚠ {n} trop gros pour la base en ligne — non publié")
            continue
        todo.append((doc, text, fp))

    # Un fichier disparu (set livré) sort aussi de la base. Jamais si l'index manque : un
    # Drive à moitié monté ressemblerait à « tout a été supprimé ».
    gone = []
    if "sort_index.json" in names:
        present = {n[:-len(".json")] for n in names}
        gone = [d for d in cache if d not in present]
    if not todo and not gone:
        return 0, 0

    db = client or _client()
    col = db.collection(COLLECTION)
    try:
        for doc, text, fp in todo:
            col.document(doc).set({"json": text, "updated": now},
                                  retry=None, timeout=TIMEOUT)
            cache[doc] = {"fp": fp, "at": now}
        for doc in gone:
            col.document(doc).delete(retry=None, timeout=TIMEOUT)
            cache.pop(doc, None)
    finally:
        _write_cache(cache)          # ce qui est passé est passé, même si la suite échoue
    return len(todo), len(gone)


def publish_quietly(log=print):
    """Pour le poller : la base en ligne est un affichage, jamais une raison d'échouer."""
    try:
        sent, gone = publish(log=log)
        if sent or gone:
            log(f"en ligne : {sent} document(s) publiés, {gone} retirés")
    except ImportError:
        log("  ⚠ base en ligne : il manque google-cloud-firestore (pip install)")
    except Exception as e:
        log(f"  ⚠ base en ligne non mise à jour : {str(e)[:120]}")


def main():
    import argparse
    ap = argparse.ArgumentParser(description="Publie l'état du PC dans Firestore.")
    ap.add_argument("--force", action="store_true", help="tout republier")
    args = ap.parse_args()
    if not enabled():
        print(f"Pas de clé : {key_path()}")
        return
    sent, gone = publish(force=args.force)
    print(f"{sent} document(s) publiés, {gone} retirés")


if __name__ == "__main__":
    main()
