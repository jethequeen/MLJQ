/**
 * MLJQ — FACTURES mensuelles à Canada First Bricks / USA First Bricks.
 *
 * Le 31 vers 23 h 55, CFB et UFB envoient un « Bricklink Inventory Vendor Report » par
 * vendeur : Bino (Binobrick, 9451-4502 QC inc.) et MLJQ (MLJQ S.E.N.C.). Chaque rapport
 * donne « Total payout for the month » — ce que le consignataire nous doit, AVANT taxes.
 * Le contrat (art. 6.5) exige une facture distincte par consignataire : jusqu'à 4 factures.
 *
 *   CFB (CAD) : payout + TPS 5 % + TVQ 9,975 %       (client canadien)
 *   UFB (CAD) : payout USD × taux, sans taxes         (exportation)
 *
 * Le taux : celui de la Banque du Canada (FXUSDCAD) du 1er du mois, −1 %. Ce n'est PAS
 * forcément celui de Manon (elle prend XE, et le contrat MLJQ parle de la Banque de
 * Montréal) : c'est un taux PROVISOIRE, et le bouton « Factures CFB » de l'application
 * refait les factures avec le taux qu'elle envoie.
 *
 * Quand les 4 rapports sont là ET que le taux du 1er est publié (vers 16 h 30), un seul
 * courriel part vers INV_EMAIL_TO avec les PDF en pièces jointes. Un payout à 0 $ ne fait
 * pas de facture. Si un rapport manque encore le 3, on envoie ce qu'on a en le disant.
 * Chaque mois n'est envoyé automatiquement qu'UNE fois (propriété de script).
 *
 * Demande manuelle (application PC) : _app/factures_demande.json
 *     {id, ym:'2026-10', rate?:1.3863, issueDate?:'2026-11-01', vendors?:['MLJQ']}
 * Résultat écrit dans _app/factures_etat.json, que l'application relit.
 *
 * ── INSTALLATION (une seule fois) ─────────────────────────────────────────────
 * Dans l'éditeur Apps Script : choisir installInvoiceTrigger ▸ Exécuter, et accepter les
 * autorisations (envoyer des courriels, lire Gmail, appeler la Banque du Canada).
 * ─────────────────────────────────────────────────────────────────────────────
 */

var INV_EMAIL_TO = 'jeremie.queenton@gmail.com';
var INV_REQUEST_FILE = 'factures_demande.json';
var INV_STATUS_FILE = 'factures_etat.json';
var INV_FX_SPREAD = 0.01;            // « taux du jour −1 % »
var INV_TPS = 0.05;
var INV_TVQ = 0.09975;
var INV_WAIT_UNTIL_DAY = 3;          // après le 3, on envoie même s'il manque un rapport
var INV_AUTO_LAST_DAY = 15;          // après le 15, plus d'envoi automatique pour ce mois
var INV_SENDERS = 'from:(donotreply@canadafirstbricks.com OR donotreply@usafirstbricks.com)';

var INV_CFB_ADDRESS = '5525, chemin de la Côte-de-Liesse\nSaint-Laurent (Québec) H4P 1A1';

// Les deux vendeurs. Bino garde les noms que boxoffice-quebec met depuis juin (acceptés par
// Manon) ; MLJQ prend ceux de son contrat de consignation signé.
var INV_VENDORS = [
  {
    key: 'Bino', aliases: ['Bino'], label: 'Binobrick', prefix: '',
    issuer: {
      name: '9451-4502 QC inc.',
      address: '441, rue Le Corbusier\nBeloeil (Québec) J3G 3N8',
      email: 'jeremie.queenton@gmail.com',
      gst: '757925409 RT0001', qst: '1228939028 TQ0001',
    },
    clients: {
      CFB: { name: 'Canada First Bricks', address: INV_CFB_ADDRESS },
      UFB: { name: 'USA First Bricks', address: INV_CFB_ADDRESS },
    },
  },
  {
    // Le portail US a déjà affiché le vendeur « MLJC » : on accepte les deux.
    key: 'MLJQ', aliases: ['MLJQ', 'MLJC'], label: 'MLJQ', prefix: 'MLJQ-',
    issuer: {
      name: 'MLJQ S.E.N.C.',
      address: '441, rue Le Corbusier\nBeloeil (Québec) J3G 3N8',
      email: 'jeremie.queenton@gmail.com',
      gst: '756555173 RT0001', qst: '1234135861 TQ0001',
    },
    clients: {
      CFB: { name: 'Distribution Canada First Bricks inc.',
             address: '5525, chemin de la Côte-de-Liesse\nMontréal (Québec) H4P 1A1' },
      UFB: { name: 'USA First Bricks inc.',
             address: '123 Distribution Way, Suite 110\nPlattsburgh, NY 12901\nÉtats-Unis' },
    },
  },
];

var INV_KINDS = ['CFB', 'UFB'];
var EN_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August',
                 'September', 'October', 'November', 'December'];
var FR_MONTHS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août',
                 'septembre', 'octobre', 'novembre', 'décembre'];


// ── Petits outils purs (testables hors Apps Script) ─────────────────────────

function invRound2_(n) { return Math.round((Number(n) || 0) * 100) / 100; }

function invPad_(n) { return (n < 10 ? '0' : '') + n; }

/** '2026-10' → '2026-11' (mois suivant) ou '2026-09' (delta −1). */
function invAddMonths_(ym, delta) {
  var y = Number(ym.slice(0, 4)), m = Number(ym.slice(5, 7)) - 1 + delta;
  y += Math.floor(m / 12); m = ((m % 12) + 12) % 12;
  return y + '-' + invPad_(m + 1);
}

function invMonthLabel_(ym) { return FR_MONTHS[Number(ym.slice(5, 7)) - 1] + ' ' + ym.slice(0, 4); }

function invLastDay_(ym) {
  return new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0)).getUTCDate();
}

/** '2026-11-01' → '1er novembre 2026'. */
function invFrDate_(ymd) {
  var d = Number(ymd.slice(8, 10));
  return (d === 1 ? '1er' : String(d)) + ' ' + FR_MONTHS[Number(ymd.slice(5, 7)) - 1] + ' ' + ymd.slice(0, 4);
}

/** Montant à la française : '1 234,56' (espaces insécables possibles) → 1234.56. */
function invParseMoney_(s) {
  var t = String(s).replace(/[\s  ]/g, '');
  if (t.indexOf(',') >= 0) t = t.replace(/\./g, '').replace(',', '.');
  var n = parseFloat(t);
  return isFinite(n) ? n : null;
}

function invFmt_(n, cur) {
  var neg = n < 0, s = Math.abs(invRound2_(n)).toFixed(2).split('.');
  s[0] = s[0].replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return (neg ? '-' : '') + s[0] + ',' + s[1] + ' $' + (cur === 'USD' ? ' US' : '');
}

function invEsc_(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Un rapport à partir du sujet et du texte d'un courriel, ou null s'il n'en est pas un.
 *  « CFB: Bricklink Inventory Vendor Report for MLJQ - October 2026 » */
function invParseReport_(subject, body) {
  var m = String(subject).match(/\b(CFB|UFB):\s*Bricklink Inventory Vendor Report for\s+(.+?)\s+-\s+([A-Za-z]+)\s+(\d{4})/);
  if (!m) return null;
  var mi = EN_MONTHS.indexOf(m[3]);
  if (mi < 0) return null;
  var vendor = null;
  INV_VENDORS.forEach(function (v) { if (v.aliases.indexOf(m[2]) >= 0) vendor = v.key; });
  if (!vendor) return null;
  var p = String(body).match(/Total payout for the month:\s*([\d\s  .,]+?)\s*\$\s*(CA|US)/);
  var s = String(body).match(/Total sales for the month:\s*([\d\s  .,]+?)\s*\$\s*(CA|US)/);
  return {
    kind: m[1], vendor: vendor, ym: m[4] + '-' + invPad_(mi + 1),
    payout: p ? invParseMoney_(p[1]) : null,
    sales: s ? invParseMoney_(s[1]) : null,
    currency: m[1] === 'UFB' ? 'USD' : 'CAD',
  };
}

/** Le taux à utiliser pour issueDate, à partir des observations Valet triées
 *  [{d:'2026-10-30', v:1.4003}, …]. ready=false quand le taux du jour peut encore venir. */
function invPickRate_(obs, issueDate, nowYmd) {
  var best = null;
  obs.forEach(function (o) { if (o.d <= issueDate && (!best || o.d > best.d)) best = o; });
  if (!best) return { ready: false };
  var dow = new Date(issueDate + 'T12:00:00Z').getUTCDay();
  var weekday = dow >= 1 && dow <= 5;
  // Un jour ouvrable sans taux : il n'est peut-être pas encore publié (16 h 30). On attend
  // le lendemain avant de conclure à un congé et de prendre le dernier taux connu.
  if (best.d !== issueDate && weekday && nowYmd <= issueDate) return { ready: false };
  var rate = Math.round(best.v * (1 - INV_FX_SPREAD) * 10000) / 10000;
  return { ready: true, rate: rate, boc: best.v, bocDate: best.d };
}

/** Le modèle d'une facture. report = {payout, sales, currency}. */
function invBuild_(vendor, kind, report, ym, issueDate, rate, rateNote) {
  var payout = invRound2_(report.payout);
  var inv = {
    vendor: vendor.key, vendorLabel: vendor.label, kind: kind,
    number: vendor.prefix + kind + '-' + ym,
    issueDate: issueDate, ym: ym, periodLabel: invMonthLabel_(ym),
    start: ym + '-01', end: ym + '-' + invPad_(invLastDay_(ym)),
    issuer: vendor.issuer, client: vendor.clients[kind],
    store: kind === 'CFB' ? 'Canada First Bricks' : 'USA First Bricks',
    payout: payout, currencyNative: report.currency, taxable: kind === 'CFB',
  };
  if (kind === 'UFB') {
    inv.rate = rate; inv.rateNote = rateNote;
    inv.subtotal = invRound2_(payout * rate);
    inv.tps = 0; inv.tvq = 0; inv.total = inv.subtotal;
  } else {
    inv.subtotal = payout;
    inv.tps = invRound2_(payout * INV_TPS);
    inv.tvq = invRound2_(payout * INV_TVQ);
    inv.total = invRound2_(payout + inv.tps + inv.tvq);
  }
  return inv;
}

/** Le HTML d'une facture, pensé pour la conversion PDF d'Apps Script (tableaux, pas de flex). */
function invHtml_(inv) {
  var nl = function (s) { return invEsc_(s).replace(/\n/g, '<br>'); };
  var muted = 'color:#666666;';
  var row = function (label, value, style) {
    return '<tr><td style="padding:5px 0;' + (style || '') + '">' + label + '</td>' +
      '<td style="padding:5px 0;text-align:right;' + (style || '') + '">' + value + '</td></tr>';
  };
  var calc = row('Montant net (payout) — rapport ' + inv.kind + ' de ' + inv.periodLabel,
                 invFmt_(inv.payout, inv.currencyNative), muted);
  if (inv.kind === 'UFB') {
    calc += row('Taux de conversion USD → CAD appliqué', String(inv.rate).replace('.', ','), muted);
    if (inv.rateNote) calc += row('<span style="font-size:8pt">' + invEsc_(inv.rateNote) + '</span>', '', muted);
  }
  var totals = '';
  if (inv.taxable) {
    totals += row('Sous-total', invFmt_(inv.subtotal), muted);
    totals += row('TPS (5 %)', invFmt_(inv.tps), muted);
    totals += row('TVQ (9,975 %)', invFmt_(inv.tvq), muted);
  }
  totals += row('<b>TOTAL</b>', '<b>' + invFmt_(inv.total) + '</b>', 'font-size:13pt;border-top:1px solid #cccccc;');
  var footer = inv.taxable
    ? 'Toutes les sommes sont en dollars canadiens (CAD). Vente de pièces à ' + invEsc_(inv.client.name) + ' — TPS et TVQ en sus.'
    : 'Toutes les sommes sont en dollars canadiens (CAD). Vente de pièces à ' + invEsc_(inv.client.name) + ' — exportation hors Canada, exonérée de TPS/TVQ.';

  return '<html><head><meta charset="utf-8"><style>' +
    'body{font-family:Arial,Helvetica,sans-serif;font-size:10pt;color:#1a1a1a;margin:36px}' +
    'table{border-collapse:collapse;width:100%}h1{margin:0}' +
    '.k{font-size:8pt;font-weight:bold;color:#666666;letter-spacing:1px;padding-top:22px}' +
    '</style></head><body>' +
    '<table><tr>' +
    '<td style="vertical-align:top"><h1 style="font-size:17pt">' + invEsc_(inv.issuer.name) + '</h1>' +
    '<div style="' + muted + 'font-size:9pt">' + nl(inv.issuer.address) + '<br>' + invEsc_(inv.issuer.email) +
    '<br>No TPS : ' + invEsc_(inv.issuer.gst) + '<br>No TVQ : ' + invEsc_(inv.issuer.qst) + '</div></td>' +
    '<td style="vertical-align:top;text-align:right"><h1 style="font-size:22pt;color:#2b7a2b">FACTURE</h1>' +
    'No ' + invEsc_(inv.number) + '<br>Date : ' + invFrDate_(inv.issueDate) +
    '<br>Période : ' + invEsc_(inv.periodLabel) + '</td></tr></table>' +
    '<div class="k">FACTURER À</div>' +
    '<div style="font-size:12pt;font-weight:bold;margin-top:4px">' + invEsc_(inv.client.name) + '</div>' +
    '<div style="' + muted + 'font-size:9pt">' + nl(inv.client.address) + '</div>' +
    '<div style="margin-top:6px;font-size:9pt">Ventes réalisées chez : ' + invEsc_(inv.store) +
    '<br>Du ' + invFrDate_(inv.start) + ' au ' + invFrDate_(inv.end) + '</div>' +
    '<div class="k">CALCUL DU MONTANT FACTURÉ</div><table>' + calc + '</table>' +
    '<div class="k">FACTURATION</div><table>' + row('Pièces de LEGO', invFmt_(inv.subtotal)) + '</table>' +
    '<table style="width:55%;margin-left:45%;margin-top:6px">' + totals + '</table>' +
    '<p style="margin-top:60px;text-align:center;font-size:8pt;' + muted + '">' + footer + '</p>' +
    '</body></html>';
}

/** Le corps du courriel qui porte toutes les factures du mois. */
function invEmailHtml_(ym, invoices, notes, rateInfo) {
  var rows = invoices.map(function (inv) {
    return '<tr><td style="padding:6px 10px;border-bottom:1px solid #eee">' + invEsc_(inv.number) + '</td>' +
      '<td style="padding:6px 10px;border-bottom:1px solid #eee">' + invEsc_(inv.issuer.name) + '</td>' +
      '<td style="padding:6px 10px;border-bottom:1px solid #eee">' + invEsc_(inv.client.name) + '</td>' +
      '<td style="padding:6px 10px;border-bottom:1px solid #eee;text-align:right">' + invFmt_(inv.payout, inv.currencyNative) + '</td>' +
      '<td style="padding:6px 10px;border-bottom:1px solid #eee;text-align:right"><b>' + invFmt_(inv.total) + '</b></td></tr>';
  }).join('');
  var rate = rateInfo
    ? '<p style="color:#666;font-size:13px">Taux UFB : ' + String(rateInfo.rate).replace('.', ',') + ' — ' + invEsc_(rateInfo.note) +
      '. Si Manon envoie un autre taux, refaire les factures avec le bouton « Factures CFB » de l\'application.</p>'
    : '';
  var extra = notes.length
    ? '<ul style="color:#7a5b00">' + notes.map(function (n) { return '<li>' + invEsc_(n) + '</li>'; }).join('') + '</ul>'
    : '';
  return '<div style="font-family:Arial,sans-serif;max-width:720px;color:#1a1a1a">' +
    '<h2>Factures — ' + invMonthLabel_(ym) + '</h2>' +
    (invoices.length
      ? '<p>' + invoices.length + (invoices.length > 1 ? ' factures ci-jointes' : ' facture ci-jointe') + ', en CAD.</p>' +
        '<table style="border-collapse:collapse;width:100%;font-size:14px">' +
        '<tr style="text-align:left;color:#666;font-size:12px"><th style="padding:6px 10px">No</th><th style="padding:6px 10px">Émetteur</th>' +
        '<th style="padding:6px 10px">Client</th><th style="padding:6px 10px;text-align:right">Payout</th>' +
        '<th style="padding:6px 10px;text-align:right">Total facturé</th></tr>' + rows + '</table>'
      : '<p>Aucune facture à produire.</p>') +
    rate + extra + '</div>';
}


// ── Apps Script : Gmail, Banque du Canada, PDF, courriel ────────────────────

function invTz_() { return Session.getScriptTimeZone(); }
function invToday_() { return Utilities.formatDate(new Date(), invTz_(), 'yyyy-MM-dd'); }

/** Les rapports du mois ym trouvés dans Gmail : {'Bino/CFB': report, …}. */
function invFindReports_(ym) {
  var next = invAddMonths_(ym, 1);
  var q = INV_SENDERS + ' subject:"Inventory Vendor Report" "' + EN_MONTHS[Number(ym.slice(5, 7)) - 1] +
    ' ' + ym.slice(0, 4) + '" after:' + ym.replace('-', '/') + '/' + invPad_(invLastDay_(ym) - 2) +
    ' before:' + invAddMonths_(next, 1).replace('-', '/') + '/01';
  var found = {};
  GmailApp.search(q, 0, 50).forEach(function (thread) {
    thread.getMessages().forEach(function (msg) {
      var r = invParseReport_(msg.getSubject(), msg.getPlainBody());
      if (!r || r.ym !== ym) return;
      var key = r.vendor + '/' + r.kind;
      if (!found[key] || msg.getDate() > found[key].date) { r.date = msg.getDate(); found[key] = r; }
    });
  });
  return found;
}

/** Taux Banque du Canada pour issueDate (voir invPickRate_). */
function invBocRate_(issueDate) {
  var start = new Date(issueDate + 'T12:00:00Z');
  start.setUTCDate(start.getUTCDate() - 10);
  var url = 'https://www.bankofcanada.ca/valet/observations/FXUSDCAD/json?start_date=' +
    start.toISOString().slice(0, 10) + '&end_date=' + issueDate;
  var res = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) throw new Error('Banque du Canada : HTTP ' + res.getResponseCode());
  var obs = (JSON.parse(res.getContentText()).observations || []).map(function (o) {
    return { d: o.d, v: Number(o.FXUSDCAD && o.FXUSDCAD.v) };
  }).filter(function (o) { return o.v > 0; });
  return invPickRate_(obs, issueDate, invToday_());
}

/**
 * Produit et envoie les factures du mois ym. opts : {rate, issueDate, vendors, auto}.
 * Retourne un résumé (aussi écrit dans factures_etat.json), ou {waiting} quand on attend.
 */
function invRun_(ym, opts) {
  opts = opts || {};
  var issueDate = opts.issueDate || (invAddMonths_(ym, 1) + '-01');
  var reports = invFindReports_(ym);
  var vendors = INV_VENDORS.filter(function (v) { return !opts.vendors || opts.vendors.indexOf(v.key) >= 0; });

  var missing = [];
  vendors.forEach(function (v) {
    INV_KINDS.forEach(function (k) { if (!reports[v.key + '/' + k]) missing.push(v.label + ' ' + k); });
  });
  if (opts.auto && missing.length && Number(invToday_().slice(8, 10)) <= INV_WAIT_UNTIL_DAY &&
      invToday_().slice(0, 7) === invAddMonths_(ym, 1)) {
    return { waiting: 'rapports manquants : ' + missing.join(', ') };
  }

  var needUfb = vendors.some(function (v) {
    var r = reports[v.key + '/UFB'];
    return r && r.payout > 0;
  });
  var rateInfo = null;
  if (needUfb) {
    if (opts.rate > 0) {
      rateInfo = { rate: Number(opts.rate), note: 'taux fourni manuellement' };
    } else {
      var boc = invBocRate_(issueDate);
      if (!boc.ready) return { waiting: 'taux de la Banque du Canada du ' + issueDate + ' pas encore publié' };
      rateInfo = { rate: boc.rate, boc: boc.boc, bocDate: boc.bocDate,
                   note: 'taux PROVISOIRE : Banque du Canada du ' + invFrDate_(boc.bocDate) + ' (' +
                         String(boc.boc).replace('.', ',') + ') −1 %' };
    }
  }

  var invoices = [], notes = [], files = [];
  missing.forEach(function (m) { notes.push('Rapport ' + m + ' introuvable dans Gmail — pas de facture.'); });
  vendors.forEach(function (v) {
    INV_KINDS.forEach(function (k) {
      var r = reports[v.key + '/' + k];
      if (!r) return;
      if (r.payout == null) { notes.push('Rapport ' + v.label + ' ' + k + ' : payout illisible — pas de facture.'); return; }
      if (!(r.payout > 0)) { notes.push(v.label + ' ' + k + ' : payout de 0 $ — pas de facture.'); return; }
      var inv = invBuild_(v, k, r, ym, issueDate, rateInfo && rateInfo.rate, rateInfo && rateInfo.note);
      invoices.push(inv);
      files.push(Utilities.newBlob(invHtml_(inv), 'text/html', inv.number + '.html')
        .getAs('application/pdf').setName(inv.number + '.pdf'));
    });
  });

  var subject = 'Factures ' + invMonthLabel_(ym) + ' — ' +
    vendors.map(function (v) { return v.label; }).join(' & ') + ' (CFB & UFB)' +
    (rateInfo && !(opts.rate > 0) ? ' — taux provisoire' : '');
  var text = 'Factures ' + invMonthLabel_(ym) + '\n\n' + invoices.map(function (i) {
    return i.number + ' · ' + i.issuer.name + ' → ' + i.client.name + ' : ' + invFmt_(i.total);
  }).join('\n') + (notes.length ? '\n\n' + notes.join('\n') : '');
  GmailApp.sendEmail(opts.to || INV_EMAIL_TO, subject, text, {
    htmlBody: invEmailHtml_(ym, invoices, notes, rateInfo),
    attachments: files, name: 'Factures CFB',
  });

  return {
    ym: ym, sentAt: new Date().toISOString(), issueDate: issueDate, to: opts.to || INV_EMAIL_TO,
    rate: rateInfo, notes: notes,
    invoices: invoices.map(function (i) {
      return { number: i.number, vendor: i.vendor, kind: i.kind, payout: i.payout,
               currency: i.currencyNative, total: i.total };
    }),
  };
}

function invSaveStatus_(update) {
  var st = readJson_(INV_STATUS_FILE) || {};
  st.months = st.months || {};
  if (update.result && update.result.ym) st.months[update.result.ym] = update.result;
  if (update.request) st.lastRequest = update.request;
  st.checkedAt = new Date().toISOString();
  writeJson_(INV_STATUS_FILE, st);
}

/** Le déclencheur (toutes les 10 min) : demande manuelle d'abord, puis l'envoi mensuel. */
function checkInvoices() {
  var props = PropertiesService.getScriptProperties();

  // 1) Une demande de l'application PC, traitée une seule fois (par son id).
  var req = readJson_(INV_REQUEST_FILE);
  if (req && req.id && props.getProperty('factures_demande_faite') !== String(req.id)) {
    props.setProperty('factures_demande_faite', String(req.id));
    var out;
    try {
      var res = invRun_(req.ym, { rate: Number(req.rate) || 0, issueDate: req.issueDate || '',
                                  vendors: req.vendors || null });
      out = { id: req.id, ok: !res.waiting, at: new Date().toISOString(),
              message: res.waiting ? 'En attente : ' + res.waiting : 'Courriel envoyé', result: res };
      invSaveStatus_({ request: out, result: res.waiting ? null : res });
    } catch (e) {
      invSaveStatus_({ request: { id: req.id, ok: false, at: new Date().toISOString(), message: String(e) } });
    }
  }

  // 2) L'envoi automatique du mois qui vient de finir.
  var today = invToday_();
  if (Number(today.slice(8, 10)) > INV_AUTO_LAST_DAY) return;
  var ym = invAddMonths_(today.slice(0, 7), -1);
  if (props.getProperty('factures_auto_' + ym)) return;
  var r = invRun_(ym, { auto: true });
  if (r.waiting) { Logger.log('Factures ' + ym + ' : ' + r.waiting); return; }
  props.setProperty('factures_auto_' + ym, r.sentAt);
  invSaveStatus_({ result: r });
}

/** À exécuter UNE fois dans l'éditeur : autorisations + déclencheur aux 10 minutes. */
function installInvoiceTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'checkInvoices') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('checkInvoices').timeBased().everyMinutes(10).create();
  checkInvoices();
}
