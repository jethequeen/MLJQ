# -*- coding: utf-8 -*-
"""Assemble la nouvelle app (cloud/public) à partir de la page ACTUELLE du téléphone.

Aucune copie à entretenir : la page vient d'appscript/SortPack_mobile_page.html et les
fonctions de lecture sont extraites telles quelles de SortPack_mobile.gs. On extrait par
NOM, jamais le fichier entier : il porte le jeton du web app de comptabilité, et ce qui sort
d'ici est servi publiquement.

    python cloud/build.py
"""
import io
import json
import os
import re
import sys

sys.stdout.reconfigure(encoding="utf-8")

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
OUT = os.path.join(HERE, "public")
READS = ("getSets", "getDashboard", "getRestants", "getCatalogue")
CONSTS = ("STATUS_FILE", "INDEX_FILE", "COMMANDS_FILE", "DASHBOARD_FILE", "BATCH_FILE",
          "BAG_HELP_FILE", "CATALOGUE_FILE", "CAT_SESSIONS_FILE", "CAT_SENT_KEY",
          "GLOBAL_ACTIONS", "BATCH_ACTIONS")


def read(*p):
    return io.open(os.path.join(*p), encoding="utf-8").read().replace("\r\n", "\n")


def write(name, text):
    with io.open(os.path.join(OUT, name), "w", encoding="utf-8", newline="\n") as f:
        f.write(text)


def extract(gs):
    parts = []
    for c in CONSTS:
        m = re.search(r"^var %s\s*=.*?;[^\n]*$" % c, gs, re.M | re.S)
        if not m:
            sys.exit("constante introuvable dans le .gs : " + c)
        parts.append(m.group(0))
    for f in READS:
        m = re.search(r"^function %s\(.*?^}$" % f, gs, re.M | re.S)
        if not m:
            sys.exit("fonction introuvable dans le .gs : " + f)
        parts.append(m.group(0))
    return "\n".join(parts)


def secrets(gs):
    """Ce qui ne doit JAMAIS sortir : le jeton, l'URL du web app, l'ID du dossier."""
    out = []
    for name in ("SECRET", "WEBAPP_URL", "CFB_FOLDER_ID"):
        m = re.search(r"^var %s\s*=\s*['\"]([^'\"]+)" % name, gs, re.M)
        if not m:
            sys.exit("%s introuvable : impossible de vérifier qu'il ne fuit pas" % name)
        out.append(m.group(1))
    return out


BRIDGE = """
<div id="gate"><div id="gate_m">Chargement…</div><button id="gate_b" style="display:none"></button></div>
<div id="ro">Aperçu en direct · lecture seule</div>
<style>
  #gate{ position:fixed; inset:0; z-index:9999; display:flex; flex-direction:column; gap:18px;
         align-items:center; justify-content:center; padding:24px; text-align:center;
         background:#0d1117; color:#e6edf3; font:600 17px system-ui,sans-serif; }
  #gate.off{ display:none; }
  #gate_b{ font:600 15px system-ui,sans-serif; padding:12px 20px; border-radius:10px;
           border:0; background:#1f6feb; color:#fff; }
  #ro{ text-align:center; font:600 12px system-ui,sans-serif; padding:5px;
       background:#9a6700; color:#fff; }
</style>
<script>
window.__MIRROR__ = null;
(function(){
  __GS__
  function readJson_(name){
    var t = (window.__MIRROR__ || {})[name.replace(/\\.json$/, '')];
    if (!t) return null;
    try { return JSON.parse(t); } catch (e) { return null; }
  }
  var READS = {__READS__};
  var queue = [];
  window.__flush__ = function(){ var q = queue; queue = []; q.forEach(function(f){ f(); }); };
  function maker(){
    var ok = null, ko = null;
    var api = new Proxy({}, { get: function(_, name){
      if (name === 'withSuccessHandler') return function(f){ ok = f; return api; };
      if (name === 'withFailureHandler') return function(f){ ko = f; return api; };
      return function(){
        var args = arguments;
        function go(){
          if (!READS[name]) {
            if (ko) ko(new Error('lecture seule pour l’instant — utilise l’app actuelle'));
            window.load(true);          // défait ce que l'écran avait déjà coché
            return;
          }
          var v;
          try { v = READS[name].apply(null, args); }
          catch (e) { if (ko) ko(e); return; }
          if (ok) ok(v);
        }
        if (window.__MIRROR__) setTimeout(go, 0); else queue.push(go);
      };
    }});
    return api;
  }
  window.google = { script: { get run(){ return maker(); } } };
})();
</script>
"""


def main():
    page = read(ROOT, "appscript", "SortPack_mobile_page.html")
    gs = read(ROOT, "appscript", "SortPack_mobile.gs")
    bridge = (BRIDGE.replace("__READS__", ", ".join("%s:%s" % (f, f) for f in READS))
              .replace("__GS__", extract(gs)))
    head = ('<meta name="viewport" content="width=device-width, initial-scale=1, '
            'viewport-fit=cover">\n<link rel="manifest" href="/manifest.json">\n'
            '<meta name="theme-color" content="#0d1117">\n')
    page = page.replace('<head>\n', '<head>\n' + head, 1)
    body = re.search(r"<body[^>]*>", page)
    page = page[:body.end()] + bridge + page[body.end():]
    # La DERNIÈRE balise : la fenêtre webcam écrit son propre </body> dans une chaîne JS.
    at = page.rindex("</body>")
    page = page[:at] + '<script type="module" src="/adapter.js"></script>\n' + page[at:]

    os.makedirs(OUT, exist_ok=True)
    icon = re.search(r'apple-touch-icon" href="data:image/png;base64,([^"]+)"', page)
    import base64
    with open(os.path.join(OUT, "icon.png"), "wb") as f:
        f.write(base64.b64decode(icon.group(1)))
    write("manifest.json", json.dumps({
        "name": "Sort & Pack (direct)", "short_name": "Sort & Pack", "start_url": "/",
        "display": "standalone", "background_color": "#0d1117", "theme_color": "#0d1117",
        "icons": [{"src": "/icon.png", "sizes": "180x180", "type": "image/png"}]},
        ensure_ascii=False, indent=2))
    adapter = read(HERE, "adapter.js")
    for s in secrets(gs):
        if s in page or s in adapter:
            sys.exit("ARRÊT : une valeur secrète du .gs se retrouverait en ligne")
    write("adapter.js", adapter)
    write("index.html", page)
    print("app assemblée :", OUT)


if __name__ == "__main__":
    main()
