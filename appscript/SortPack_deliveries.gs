/**
 * MLJQ — suivi des LIVRAISONS par courriel.
 *
 * Un set acheté passe en « En attente de livraison » et doit en sortir tout seul quand le
 * colis arrive. Deux courriels servent à ça, et aucun des deux ne suffit seul :
 *
 *   Amazon  « Expédié : 5 « LEGO Disney and Pixar Toy... » »
 *           → dit QUOI et COMBIEN, mais jamais que c'est arrivé. Le sujet coupe le titre,
 *             souvent avant le numéro de set : c'est le CORPS qui fait foi (parseAmazon_).
 *   Intelcom « Hourra! Votre colis est arrivé! »
 *           → dit QUE c'est arrivé, jamais QUOI (le numéro de suivi INTLCM… n'apparaît dans
 *             aucun courriel d'Amazon).
 *
 * On croise donc les deux, et l'appariement est une INFÉRENCE assumée : une livraison
 * constatée solde l'expédition en attente la plus ancienne. C'est faux le jour où deux colis
 * arrivent dans le désordre — d'où le fait que tout soit écrit dans deliveries.json plutôt
 * que décidé ici : le PC garde la trace de ce qu'il a apparié, et on peut le corriger.
 *
 * Portée Gmail : ce fichier LIT la boîte de réception. La première exécution redemandera
 * l'autorisation du projet Apps Script (scope gmail.readonly) — c'est normal.
 *
 * ── INSTALLATION ─────────────────────────────────────────────────────────────
 * 1) Ajouter ce fichier au projet Apps Script du téléphone (il réutilise ses helpers
 *    readJson_ / writeJson_ / cfbFolder_).
 * 2) Déclencheur ▸ Ajouter ▸ scanDeliveries ▸ horaire ▸ toutes les heures.
 * 3) Le PC lit deliveries.json (sortpack/deliveries.py) et fait avancer les phases.
 * ─────────────────────────────────────────────────────────────────────────────
 */

var DELIVERIES_FILE = 'deliveries.json';

// On ne remonte pas indéfiniment : une boîte de réception a des années de commandes, et un
// colis livré il y a six mois n'apprend plus rien.
var DELIVERY_LOOKBACK_DAYS = 60;

// Les expéditeurs. Séparés parce qu'ils disent des choses différentes, pas par symétrie.
var SHIP_QUERY = 'from:shipment-tracking@amazon.ca';
var DELIVERED_QUERY = 'from:notifications@qc.intelcom.ca';
// Costco ne previent pas qu'il expedie : sa CONFIRMATION DE COMMANDE est le premier (et
// souvent le seul) courriel qui dise quoi, combien, et quand c'est attendu. On la traite
// donc comme une expedition — « quelque chose s'en vient » — avec sa date estimee.
var COSTCO_QUERY = 'from:orders.costco.ca';


/** Un sujet d'expédition Amazon, en français ou en anglais (la langue dépend du compte). */
var SHIP_SUBJECT = /exp[ée]di|shipped/i;

// Le courriel qui dit qu'un colis est ARRIVÉ — et seulement lui. Intelcom en envoie trois
// autres pour le même colis (« Nous avons votre colis », « Votre livraison est prévue pour
// aujourd'hui », « Votre colis arrive d'ici une heure ») : compter ceux-là aurait sorti un
// set de l'attente avant que la boîte soit là, et soldé trois expéditions avec un seul colis.
var ARRIVED_SUBJECT = /hourra|est arriv[ée]|has arrived|been delivered/i;


/** 'il y a N jours' au format que Gmail comprend (yyyy/mm/dd). */
function since_(days) {
  var d = new Date(Date.now() - days * 24 * 3600 * 1000);
  return Utilities.formatDate(d, Session.getScriptTimeZone(), 'yyyy/MM/dd');
}


/** Le numéro de set d'un sujet Amazon.
 *
 *  « Expédié : 6 « LEGO Icons Jaguar E-Type 11381 » » → {set: '11381', qty: 6}
 *
 *  Le numéro est le DERNIER groupe de 4 à 7 chiffres du titre : les noms de sets contiennent
 *  volontiers des nombres (« 1989 Batmobile », « 4x4 »), et LEGO met toujours la référence à
 *  la fin. La quantité est le nombre qui précède le titre, absent quand il n'y en a qu'un. */
function parseShipment_(subject) {
  if (!subject) return null;
  var qty = 1;
  var m = subject.match(/:\s*(\d+)\s*[«"]/);
  if (m) qty = parseInt(m[1], 10) || 1;
  var nums = String(subject).match(/\b\d{4,7}\b/g);
  if (!nums || !nums.length) return null;
  var set = nums[nums.length - 1];
  if (m && set === m[1] && nums.length > 1) set = nums[nums.length - 1];
  return { set: set, qty: qty };
}


/** Les sets LEGO d'un courriel d'expédition Amazon : [{set, qty}, …], vide s'il n'y en a pas.
 *
 *  Le sujet tronque le titre (« Expédié : 5 « LEGO Disney and Pixar Toy... » »), alors que le
 *  corps le donne en entier, suivi de sa quantité :
 *
 *    * LEGO Disney and Pixar Toy Story Alien with Pizza Planet Rocket Ride 43307 | Building…
 *      Quantité: 5
 *
 *  On coupe au « | » : ce qui suit est du texte de vendeur, où traînent « 714 Pieces » et
 *  autres nombres. Un même courriel peut porter plusieurs articles, d'où la liste. */
function parseAmazon_(subject, body) {
  var found = [];
  var lignes = String(body || '').split(/[\r\n]+/);
  for (var i = 0; i < lignes.length; i++) {
    if (!/\bLEGO\b/i.test(lignes[i])) continue;
    var nums = lignes[i].split('|')[0].match(/\b\d{4,7}\b/g);
    if (!nums) continue;
    var qty = 1;
    for (var j = i + 1; j <= i + 3 && j < lignes.length; j++) {
      var q = lignes[j].match(/(?:Quantit[ée]|Quantity)\s*:?\s*(\d+)/i);
      if (q) { qty = parseInt(q[1], 10) || 1; break; }
    }
    found.push({ set: nums[nums.length - 1], qty: qty });
  }
  if (!found.length && /\bLEGO\b/i.test(subject || '')) {
    var p = parseShipment_(subject);                 // pas de corps lisible : le sujet, à défaut
    if (p) found.push(p);
  }
  return found;
}


var MOIS_ = {january:1, february:2, march:3, april:4, may:5, june:6, july:7, august:8,
             september:9, october:10, november:11, december:12,
             janvier:1, 'février':2, fevrier:2, mars:3, avril:4, mai:5, juin:6, juillet:7,
             'août':8, aout:8, septembre:9, octobre:10, novembre:11, 'décembre':12,
             decembre:12};

/** « Estimated Delivery: Wednesday, October 14 » → '2026-10-14'.
 *
 *  Costco n'ecrit pas l'annee. On prend celle du courriel, et on avance d'un an si la date
 *  tombe plus de deux mois AVANT lui — une commande de decembre livree « January 5 ». */
function parseEta_(body, emailDate, tz) {
  if (!body) return '';
  var m = body.match(/(?:Estimated Delivery|Livraison estim[ée]e)\s*:?\s*(?:[A-Za-zÀ-ÿ]+,?\s*)?([A-Za-zÀ-ÿ]+)\s+(\d{1,2})/i);
  if (!m) return '';
  var mois = MOIS_[m[1].toLowerCase()];
  if (!mois) return '';
  var jour = parseInt(m[2], 10);
  var an = Number(Utilities.formatDate(emailDate, tz, 'yyyy'));
  var d = new Date(an, mois - 1, jour);
  if ((emailDate - d) > 60 * 24 * 3600 * 1000) d = new Date(an + 1, mois - 1, jour);
  return Utilities.formatDate(d, tz, 'yyyy-MM-dd');
}

/** Le numero de suivi d'un courriel Costco. UPS (« 1Z... ») en priorite, sinon ce qui suit
 *  le nom du transporteur. Purement informatif : l'appariement, lui, se fait sur le set. */
function parseTracking_(body) {
  if (!body) return '';
  var m = String(body).match(/\b1Z[0-9A-Z]{16}\b/);
  if (m) return m[0];
  m = String(body).match(/(?:United Parcel Service|Purolator|FedEx|Canada Post|Postes Canada|UPS)\s*:?\s*([A-Z0-9]{8,})/i);
  return m ? m[1] : '';
}


/** Le set et la quantite d'une confirmation Costco, lus dans le CORPS.
 *
 *  La ligne produit finit par la reference LEGO (« ... Race Car 42226 »), comme chez Amazon.
 *  On ne lit que les lignes qui parlent de LEGO : le corps porte aussi le numero de commande
 *  (10 chiffres), le numero d'article Costco et le numero de membre, tous plus longs. */
function parseCostco_(body) {
  if (!body) return null;
  var set = '', qty = 1;
  var lignes = String(body).split(/[\r\n]+/);
  for (var i = 0; i < lignes.length; i++) {
    if (!/LEGO/i.test(lignes[i])) continue;
    var nums = lignes[i].match(/\b\d{4,7}\b/g);
    if (nums && nums.length) { set = nums[nums.length - 1]; break; }
  }
  if (!set) return null;
  var q = body.match(/(?:Quantity|Quantit[ée])\s*:?\s*(\d+)/i);
  if (q) qty = parseInt(q[1], 10) || 1;
  return { set: set, qty: qty };
}

/** Scrute la boîte et range ce qu'elle dit dans deliveries.json. Idempotent : on réécrit la
 *  photo complète de la fenêtre, le PC se charge de l'apparier.
 *
 *  Appelée par le déclencheur horaire, et par le bouton « Vérifier les courriels » du
 *  téléphone, pour ne pas attendre l'heure quand la boîte est déjà sur la galerie. */
function scanDeliveries() {
  var after = ' after:' + since_(DELIVERY_LOOKBACK_DAYS);
  var tz = Session.getScriptTimeZone();

  var shipments = [];
  GmailApp.search(SHIP_QUERY + after, 0, 100).forEach(function (thread) {
    thread.getMessages().forEach(function (msg) {
      var subject = msg.getSubject() || '';
      if (!SHIP_SUBJECT.test(subject)) return;
      var body = '';
      try { body = msg.getPlainBody() || ''; } catch (e) { body = ''; }
      parseAmazon_(subject, body).forEach(function (p, n) {
        shipments.push({
          set: p.set, qty: p.qty,
          date: Utilities.formatDate(msg.getDate(), tz, 'yyyy-MM-dd'),
          at: Utilities.formatDate(msg.getDate(), tz, "yyyy-MM-dd'T'HH:mm:ss"),
          // L'ID sert à ne pas solder deux fois : deux sets d'un même courriel en ont besoin
          // d'un chacun. Le premier garde l'ID nu, comme dans les appariements déjà écrits.
          id: n ? msg.getId() + '#' + n : msg.getId(),
          subject: subject.slice(0, 160), source: 'amazon',
          lane: 'amazon'
        });
      });
    });
  });

  // Costco, en deux temps : la CONFIRMATION de commande vaut expedition (avec sa date
  // estimee), et le courriel « was delivered » vaut livraison. Les deux portent la ligne
  // produit, donc les deux NOMMENT le set — pas besoin d'inferer quoi que ce soit ici.
  var costcoDeliveries = [];
  GmailApp.search(COSTCO_QUERY + after, 0, 100).forEach(function (thread) {
    thread.getMessages().forEach(function (msg) {
      var subject = msg.getSubject() || '';
      var livre = /deliver|livr/i.test(subject);
      if (!livre && !/confirm/i.test(subject)) return;
      var body = '';
      try { body = msg.getPlainBody() || ''; } catch (e) { body = ''; }
      var p = parseCostco_(body);
      if (!p) return;
      var base = {
        date: Utilities.formatDate(msg.getDate(), tz, 'yyyy-MM-dd'),
        at: Utilities.formatDate(msg.getDate(), tz, "yyyy-MM-dd'T'HH:mm:ss"),
        id: msg.getId(), subject: subject.slice(0, 160), lane: 'costco'
      };
      if (livre) {
        base.set = p.set; base.qty = p.qty; base.source = 'costco';
        base.tracking = parseTracking_(body);
        costcoDeliveries.push(base);
      } else {
        base.set = p.set; base.qty = p.qty; base.source = 'costco';
        base.eta = parseEta_(body, msg.getDate(), tz);
        shipments.push(base);
      }
    });
  });

  var deliveries = costcoDeliveries.slice();
  GmailApp.search(DELIVERED_QUERY + after, 0, 100).forEach(function (thread) {
    thread.getMessages().forEach(function (msg) {
      var subject = msg.getSubject() || '';
      if (!ARRIVED_SUBJECT.test(subject)) return;
      var body = '';
      try { body = msg.getPlainBody() || ''; } catch (e) { body = ''; }
      var t = body.match(/INTLCM[A-Z0-9]+/);
      deliveries.push({
        date: Utilities.formatDate(msg.getDate(), tz, 'yyyy-MM-dd'),
        at: Utilities.formatDate(msg.getDate(), tz, "yyyy-MM-dd'T'HH:mm:ss"),
        tracking: t ? t[0] : '', id: msg.getId(),
        subject: subject.slice(0, 160), source: 'intelcom',
        // Intelcom livre pour Amazon : son courriel ne solde que des colis Amazon. Sans ce
        // cloisonnement, le FIFO aurait solde une commande Costco avec un colis Amazon.
        lane: 'amazon'
      });
    });
  });

  shipments.sort(function (a, b) { return a.at < b.at ? -1 : 1; });
  deliveries.sort(function (a, b) { return a.at < b.at ? -1 : 1; });
  writeJson_(DELIVERIES_FILE, {
    generated: Utilities.formatDate(new Date(), tz, "yyyy-MM-dd'T'HH:mm:ss"),
    lookback_days: DELIVERY_LOOKBACK_DAYS,
    shipments: shipments,
    deliveries: deliveries
  });
  return { ok: true, shipments: shipments.length, deliveries: deliveries.length };
}
