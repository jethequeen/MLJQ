// Le pont entre la page du téléphone et la base en ligne.
//
// La page appelle google.script.run.xxx() ; ici, xxx() est la VRAIE fonction du .gs, copiée
// par build.py, qui lit un miroir en mémoire des documents Firestore au lieu de Drive.
// Étape 1 : lecture seule.
import { initializeApp } from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js';
import { getAuth, GoogleAuthProvider, signInWithPopup, onAuthStateChanged, signOut,
         connectAuthEmulator }
  from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js';
import { initializeFirestore, persistentLocalCache, collection, onSnapshot,
         connectFirestoreEmulator }
  from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js';

const local = location.hostname === 'localhost' || location.hostname === '127.0.0.1';
const gate = document.getElementById('gate');
const gateMsg = document.getElementById('gate_m');
const gateBtn = document.getElementById('gate_b');

function showGate(msg, label, action) {
  gate.classList.remove('off');
  gateMsg.textContent = msg;
  gateBtn.style.display = label ? '' : 'none';
  gateBtn.textContent = label || '';
  gateBtn.onclick = action || null;
}

// Pendant qu'on tape, un nouveau rendu volerait le curseur : on attend la sortie du champ.
let late = new Set();
function typing() {
  const a = document.activeElement;
  return !!a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName);
}
function refresh(names) {
  names.forEach(n => late.add(n));
  if (typing() || !late.size) return;
  const changed = late; late = new Set();
  const touches = re => [...changed].some(n => re.test(n));
  if (touches(/^(sort_index|set_status|batches|sort_commands|catsessions)$/)) window.load(true);
  if (touches(/^(dashboard|sort_commands|batches)$/)) window.loadDash();
}
document.addEventListener('focusout', () => setTimeout(() => refresh([]), 50));

(async function () {
  const cfg = await (await fetch('/__/firebase/init.json')).json();
  const app = initializeApp(cfg);
  const auth = getAuth(app);
  const db = initializeFirestore(app, { localCache: persistentLocalCache() });
  if (local) {
    connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
    connectFirestoreEmulator(db, '127.0.0.1', 8080);
    window.__auth = auth;
  }
  const login = () => signInWithPopup(auth, new GoogleAuthProvider())
    .catch(e => showGate('Connexion échouée : ' + e.message, 'Réessayer', login));

  let stop = null;
  onAuthStateChanged(auth, user => {
    if (stop) { stop(); stop = null; }
    window.__MIRROR__ = null;
    if (!user) { showGate('Sort & Pack', 'Se connecter avec Google', login); return; }
    showGate('Chargement…');
    stop = onSnapshot(collection(db, 'pc'), snap => {
      // Cache local vide au tout premier lancement : attendre la réponse du serveur.
      if (snap.empty && snap.metadata.fromCache) return;
      const first = !window.__MIRROR__;
      const m = window.__MIRROR__ || (window.__MIRROR__ = {});
      const names = [];
      snap.docChanges().forEach(c => {
        names.push(c.doc.id);
        if (c.type === 'removed') delete m[c.doc.id]; else m[c.doc.id] = c.doc.data().json;
      });
      if (first) { gate.classList.add('off'); window.__flush__(); }
      refresh(names);
    }, err => {
      const no = err.code === 'permission-denied';
      showGate(no ? (user.email + ' n’a pas accès à cette app.') : ('Erreur : ' + err.message),
               'Changer de compte', () => signOut(auth).then(login));
    });
  });
})().catch(e => showGate('Démarrage impossible : ' + e.message));
