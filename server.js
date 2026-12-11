// Compta maison — serveur web sans dépendance (Node.js >= 22.13)
// Lancement : node server.js   (ou double-clic sur demarrer.bat)
'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const PORT = Number(process.env.PORT) || 8080;
const HOST = process.env.HOST || '0.0.0.0';
const DATA_DIR = path.join(__dirname, 'data');
const PUBLIC_DIR = path.join(__dirname, 'public');
const SESSION_DAYS = 30;

fs.mkdirSync(DATA_DIR, { recursive: true });
const DB_PATH = path.join(DATA_DIR, 'compta.db');
const COMPTES = ['banque', 'caisse'];
const OPS_SCHEMA = (name) => `
  CREATE TABLE ${name} (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    date TEXT NOT NULL,                 -- AAAA-MM-JJ
    type TEXT NOT NULL CHECK (type IN ('recette','depense','transfert')),
    montant INTEGER NOT NULL,           -- en centimes, toujours positif
    compte TEXT NOT NULL DEFAULT 'banque' CHECK (compte IN ('banque','caisse')),
                                        -- transfert : compte = compte d'origine, l'argent va vers l'autre
    libelle TEXT NOT NULL DEFAULT '',
    categorie TEXT NOT NULL DEFAULT '',
    moyen TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    encaisse INTEGER NOT NULL DEFAULT 1, -- 0 = chèque pas encore passé
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`;

// Ouvre la base et la met au format de la version actuelle (utilisé au démarrage et après une restauration)
let db;
function openDb() {
  db = new DatabaseSync(DB_PATH);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, expires INTEGER NOT NULL);
  `);

  // Création ou mise à jour de la table des opérations
  const existing = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='operations'").get();
  if (!existing) {
    db.exec(OPS_SCHEMA('operations'));
  } else if (!existing.sql.includes('transfert')) {
    // Ancienne version : on reconstruit la table (ajout des comptes et des transferts)
    const cols = db.prepare('PRAGMA table_info(operations)').all().map((c) => c.name);
    const encaisse = cols.includes('encaisse') ? 'encaisse' : '1';
    db.exec('BEGIN');
    try {
      db.exec(OPS_SCHEMA('operations_new'));
      db.exec(`INSERT INTO operations_new (id,date,type,montant,compte,libelle,categorie,moyen,note,encaisse,created_at,updated_at)
               SELECT id,date,type,montant, CASE WHEN moyen='Espèces' THEN 'caisse' ELSE 'banque' END,
                      libelle,categorie,moyen,note,${encaisse},created_at,updated_at FROM operations`);
      db.exec('DROP TABLE operations; ALTER TABLE operations_new RENAME TO operations; COMMIT');
      console.log('Base de données mise à jour (comptes Banque / Caisse).');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_op_date ON operations(date)');
  // Migration : date d'encaissement des chèques (pour le rapprochement bancaire au 31/12)
  if (!db.prepare('PRAGMA table_info(operations)').all().some((c) => c.name === 'date_encaissement')) {
    db.exec('ALTER TABLE operations ADD COLUMN date_encaissement TEXT');
  }
}
openDb();

// Vérifie qu'un fichier est bien une sauvegarde de cette application ; renvoie le nombre d'opérations
function checkBackupFile(file) {
  let t;
  try {
    t = new DatabaseSync(file, { readOnly: true });
    if (t.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') throw new Error('fichier endommagé');
    const cols = t.prepare('PRAGMA table_info(operations)').all().map((c) => c.name);
    for (const c of ['id', 'date', 'type', 'montant']) {
      if (!cols.includes(c)) throw new Error("ce n'est pas une sauvegarde de Ma Compta");
    }
    if (!t.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='settings'").get()) {
      throw new Error("ce n'est pas une sauvegarde de Ma Compta");
    }
    return t.prepare('SELECT COUNT(*) n FROM operations').get().n;
  } finally {
    t?.close();
  }
}

const removeDbFiles = (base) => {
  for (const f of [base, `${base}-wal`, `${base}-shm`]) fs.rmSync(f, { force: true });
};

// Remplace la base par une sauvegarde. Les données actuelles sont d'abord copiées dans data/.
// Le mot de passe et les connexions en cours sont conservés.
function restoreFrom(file) {
  const ops = checkBackupFile(file);
  const stamp = new Date().toISOString().slice(0, 23).replace(/[:T.]/g, '-');
  const safety = path.join(DATA_DIR, `avant-restauration-${stamp}.db`);
  db.prepare('VACUUM INTO ?').run(safety);
  const password = getSetting('password');
  const sessions = db.prepare('SELECT * FROM sessions').all();

  db.close();
  try {
    removeDbFiles(DB_PATH);
    fs.renameSync(file, DB_PATH);
    openDb();
  } catch (e) {
    // échec : on remet les données d'avant
    try { db?.close(); } catch { /* déjà fermée */ }
    removeDbFiles(DB_PATH);
    fs.copyFileSync(safety, DB_PATH);
    openDb();
    throw new Error('Restauration impossible, les données d\'avant ont été remises : ' + e.message);
  }
  if (password) setSetting('password', password);
  db.exec('DELETE FROM sessions');
  const ins = db.prepare('INSERT OR REPLACE INTO sessions(token, expires) VALUES(?,?)');
  for (const s of sessions) ins.run(s.token, s.expires);
  return { operations: ops, safety: path.basename(safety) };
}

// ---------- utilitaires ----------
const getSetting = (k) => db.prepare('SELECT value FROM settings WHERE key = ?').get(k)?.value;
const setSetting = (k, v) =>
  db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k, v);

// Solde de départ : { year, banque, caisse } (centimes, peuvent être négatifs) ou null
function getOpening() {
  const v = getSetting('opening');
  if (!v) return null;
  const o = JSON.parse(v);
  // ancien format { year, amount } : tout était en banque
  if (o.amount !== undefined) return { year: o.year, banque: o.amount, caisse: 0 };
  return o;
}

// Exercices clôturés : { "2026": "2027-03-15", ... } (année -> date de clôture)
function getLocks() {
  return JSON.parse(getSetting('locks') || '{}');
}
// Clôturer une année verrouille aussi les années antérieures (elles déterminent ses soldes d'ouverture).
// Renvoie la date de clôture qui s'applique à l'année y, ou null.
function lockOf(y) {
  const locks = getLocks();
  const k = Object.keys(locks).map(Number).filter((l) => l >= Number(y)).sort((a, b) => a - b)[0];
  return k === undefined ? null : { year: k, date: locks[k] };
}
const yearLocked = (y) => !!lockOf(y);
const todayIso = () => new Date().toISOString().slice(0, 10);
const isIsoDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d || '') && !isNaN(Date.parse(d));

function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(pw, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}
function checkPassword(pw, stored) {
  if (!stored) return false;
  const [salt, hash] = stored.split(':');
  const test = crypto.scryptSync(pw, salt, 64);
  return crypto.timingSafeEqual(test, Buffer.from(hash, 'hex'));
}

function isLocal(req) {
  const a = req.socket.remoteAddress || '';
  return a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1';
}

function parseCookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function isLogged(req) {
  const t = parseCookies(req).sid;
  if (!t) return false;
  const row = db.prepare('SELECT expires FROM sessions WHERE token = ?').get(t);
  return !!row && row.expires > Date.now();
}

function newSession(res) {
  const token = crypto.randomBytes(32).toString('hex');
  db.prepare('DELETE FROM sessions WHERE expires < ?').run(Date.now());
  db.prepare('INSERT INTO sessions(token, expires) VALUES(?,?)').run(token, Date.now() + SESSION_DAYS * 86400e3);
  res.setHeader('Set-Cookie', `sid=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_DAYS * 86400}`);
}

function send(res, status, body, type = 'application/json; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}
const fail = (res, status, message) => send(res, status, { error: message });

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 1e6) { reject(new Error('Requête trop volumineuse')); req.destroy(); }
      else chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); }
      catch { reject(new Error('JSON invalide')); }
    });
  });
}

// Effet d'une opération sur un compte (centimes, signé) :
//   recette +, dépense −, transfert − sur le compte d'origine et + sur l'autre compte.
function effectOn(o, compte) {
  if (o.type === 'transfert') return o.compte === compte ? -o.montant : o.montant;
  if (o.compte !== compte) return 0;
  return o.type === 'recette' ? o.montant : -o.montant;
}

// Soldes au 1er janvier d'une année, par compte, et chèques non encaissés au 31/12 de cette année.
//  - si un solde de départ est défini pour une année <= celle-ci : ce solde + opérations entre les deux
//    (les opérations antérieures au solde de départ sont alors ignorées : il les remplace)
//  - sinon : cumul de toutes les opérations des années précédentes
// all = toutes opérations ; cleared = sans les chèques pas encore encaissés
function yearReport(year) {
  const opening = getOpening();
  const effect = (compte) => `CASE
      WHEN type = 'recette'   AND compte = '${compte}'  THEN montant
      WHEN type = 'depense'   AND compte = '${compte}'  THEN -montant
      WHEN type = 'transfert' AND compte = '${compte}'  THEN -montant
      WHEN type = 'transfert' AND compte <> '${compte}' THEN montant
      ELSE 0 END`;
  const sumBetween = db.prepare(`SELECT
      COALESCE(SUM(${effect('banque')}),0) AS banque_all,
      COALESCE(SUM(CASE WHEN encaisse = 0 THEN 0 ELSE ${effect('banque')} END),0) AS banque_cleared,
      COALESCE(SUM(${effect('caisse')}),0) AS caisse_all,
      COALESCE(SUM(CASE WHEN encaisse = 0 THEN 0 ELSE ${effect('caisse')} END),0) AS caisse_cleared
    FROM operations WHERE date >= ? AND date < ?`);
  const withOpening = opening && opening.year <= Number(year);
  const from = withOpening ? `${opening.year}-01-01` : '0000-01-01';
  const base = withOpening ? opening : { banque: 0, caisse: 0 };
  const r = sumBetween.get(from, `${year}-01-01`);
  const report = {};
  for (const c of COMPTES) report[c] = { all: base[c] + r[`${c}_all`], cleared: base[c] + r[`${c}_cleared`] };
  // Chèques émis/reçus au plus tard le 31/12 mais pas encore passés en banque à cette date
  // (rapprochement bancaire de fin d'exercice)
  const pendingAtEnd = db.prepare(
    `SELECT * FROM operations WHERE moyen = 'Chèque' AND date >= ? AND date <= ?
       AND (encaisse = 0 OR (date_encaissement IS NOT NULL AND date_encaissement > ?)) ORDER BY date, id`
  ).all(from, `${year}-12-31`, `${year}-12-31`);
  return { report, pendingAtEnd };
}

// Lit le corps brut d'une requête (fichier envoyé), avec une taille maximale
function readRaw(req, max) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > max) { reject(new Error('fichier trop volumineux')); req.destroy(); }
      else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

// Protection simple contre le forçage du mot de passe
const failures = new Map(); // ip -> { count, until }
function isLocked(ip) {
  const f = failures.get(ip);
  return f && f.until > Date.now();
}
function noteFailure(ip) {
  const f = failures.get(ip) || { count: 0, until: 0 };
  f.count += 1;
  if (f.count >= 5) { f.until = Date.now() + 15 * 60e3; f.count = 0; }
  failures.set(ip, f);
}

function validateOperation(b) {
  const errors = [];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(b.date || '') || isNaN(Date.parse(b.date))) errors.push('date invalide');
  if (!['recette', 'depense', 'transfert'].includes(b.type)) errors.push('type invalide');
  const montant = Math.round(Number(String(b.montant).replace(',', '.')) * 100);
  if (!Number.isFinite(montant) || montant <= 0) errors.push('montant invalide (doit être > 0)');
  const str = (v, max) => String(v ?? '').trim().slice(0, max);
  const transfert = b.type === 'transfert';
  // un transfert n'a ni catégorie ni moyen de paiement
  const moyen = transfert ? '' : str(b.moyen, 40);
  // compte par défaut : la caisse pour les espèces, la banque sinon
  const compte = b.compte === undefined || b.compte === '' ? (moyen === 'Espèces' ? 'caisse' : 'banque') : b.compte;
  if (!COMPTES.includes(compte)) errors.push('compte invalide');
  // Seuls les chèques peuvent être « non encaissés » ; par défaut un nouveau chèque est en attente
  const encaisse = moyen !== 'Chèque' ? 1 : (b.encaisse === undefined ? 0 : (b.encaisse ? 1 : 0));
  // date à laquelle le chèque est passé en banque (aujourd'hui si non précisée)
  let dateEnc = null;
  if (moyen === 'Chèque' && encaisse) {
    dateEnc = b.date_encaissement || todayIso();
    if (!isIsoDate(dateEnc)) errors.push("date d'encaissement invalide");
    else if (isIsoDate(b.date) && dateEnc < b.date) errors.push("la date d'encaissement est antérieure à la date du chèque");
  }
  return {
    errors,
    op: {
      date: b.date, type: b.type, montant, compte,
      libelle: str(b.libelle, 200), categorie: transfert ? '' : str(b.categorie, 80),
      moyen, note: str(b.note, 1000), encaisse, date_encaissement: dateEnc,
    },
  };
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
};

function serveStatic(req, res, pathname) {
  const rel = pathname === '/' ? 'index.html' : pathname.slice(1);
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR)) return fail(res, 403, 'Interdit');
  fs.readFile(file, (err, data) => {
    if (err) return fail(res, 404, 'Introuvable');
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  });
}

const csvCell = (v) => {
  const s = String(v ?? '');
  return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

// ---------- export CSV (Excel) ----------
// Plusieurs tableaux à la suite : synthèse, catégories, mois par mois (une seule année) et
// opérations avec le solde de chaque compte après chaque ligne.
const MOIS = ['Janvier', 'Février', 'Mars', 'Avril', 'Mai', 'Juin', 'Juillet', 'Août', 'Septembre', 'Octobre', 'Novembre', 'Décembre'];
const NOM_COMPTE = { banque: 'Banque', caisse: 'Caisse' };
const NOM_TYPE = { recette: 'Recette', depense: 'Dépense', transfert: 'Transfert' };
const money = (c) => (c / 100).toFixed(2).replace('.', ','); // nombre lisible par Excel (sans séparateur de milliers)
const frDate = (d) => (d ? d.split('-').reverse().join('/') : '');

function buildExport(only) {
  const rows = [];
  const row = (...cells) => rows.push(cells.map(csvCell).join(';'));
  const sum = (ops, c) => ops.reduce((s, o) => s + effectOn(o, c), 0);

  // années concernées
  let years;
  if (only) years = [only];
  else {
    const set = new Set(db.prepare('SELECT DISTINCT substr(date,1,4) y FROM operations').all().map((r) => Number(r.y)));
    if (getOpening()) set.add(getOpening().year);
    years = [...set].sort((a, b) => a - b);
  }
  const byYear = new Map(years.map((y) => [y, {
    ops: db.prepare('SELECT * FROM operations WHERE substr(date,1,4) = ? ORDER BY date, id').all(String(y)),
    ...yearReport(y),
  }]));

  // en-tête
  row('Ma Compta - export comptable', getSetting('report_asso') || '');
  row('Exercice', only ? `du 01/01/${only} au 31/12/${only}` : 'Toutes les années');
  row('Édité le', frDate(todayIso()));
  row('Montants en euros. Comptabilité de trésorerie (recettes et dépenses).');
  row();

  // 1. synthèse par exercice
  row('SYNTHÈSE PAR EXERCICE');
  row('Exercice', 'Statut', 'Recettes', 'Dépenses', 'Résultat', 'Excédent / déficit',
    'Banque au 01/01', 'Caisse au 01/01', 'Total au 01/01',
    'Banque au 31/12', 'Caisse au 31/12', 'Total au 31/12',
    'Chèques non encaissés au 31/12 (nombre)', 'Chèques non encaissés au 31/12 (montant net banque)',
    'Solde attendu sur le relevé bancaire au 31/12');
  for (const y of years) {
    const { ops, report, pendingAtEnd } = byYear.get(y);
    const rec = ops.filter((o) => o.type === 'recette').reduce((s, o) => s + o.montant, 0);
    const dep = ops.filter((o) => o.type === 'depense').reduce((s, o) => s + o.montant, 0);
    const end = { banque: report.banque.all + sum(ops, 'banque'), caisse: report.caisse.all + sum(ops, 'caisse') };
    const pend = sum(pendingAtEnd, 'banque');
    const lock = lockOf(y);
    row(y, lock ? `Clôturé le ${frDate(lock.date)}` : 'Provisoire', money(rec), money(dep), money(rec - dep),
      rec - dep >= 0 ? 'Excédent' : 'Déficit',
      money(report.banque.all), money(report.caisse.all), money(report.banque.all + report.caisse.all),
      money(end.banque), money(end.caisse), money(end.banque + end.caisse),
      pendingAtEnd.length, money(pend), money(end.banque - pend));
  }
  row();

  // 2. recettes et dépenses par catégorie (une colonne par année)
  row('RECETTES ET DÉPENSES PAR CATÉGORIE');
  row('Type', 'Catégorie', ...years.map(String));
  for (const type of ['recette', 'depense']) {
    const cats = new Map(); // catégorie -> { année: montant }
    for (const y of years) {
      for (const o of byYear.get(y).ops) {
        if (o.type !== type) continue;
        const k = o.categorie || 'Sans catégorie';
        if (!cats.has(k)) cats.set(k, {});
        cats.get(k)[y] = (cats.get(k)[y] || 0) + o.montant;
      }
    }
    const names = [...cats.keys()].sort((a, b) => a.localeCompare(b, 'fr'));
    for (const n of names) row(NOM_TYPE[type], n, ...years.map((y) => money(cats.get(n)[y] || 0)));
    row(`Total ${type === 'recette' ? 'recettes' : 'dépenses'}`, '',
      ...years.map((y) => money(byYear.get(y).ops.filter((o) => o.type === type).reduce((s, o) => s + o.montant, 0))));
  }
  row();

  // 3. mois par mois (export d'une seule année)
  if (only) {
    const { ops, report } = byYear.get(only);
    row('MOIS PAR MOIS');
    row('Mois', 'Recettes', 'Dépenses', 'Résultat', 'Banque fin de mois', 'Caisse fin de mois', 'Total fin de mois');
    const bal = { banque: report.banque.all, caisse: report.caisse.all };
    MOIS.forEach((m, i) => {
      const mo = ops.filter((o) => Number(o.date.slice(5, 7)) === i + 1);
      const rec = mo.filter((o) => o.type === 'recette').reduce((s, o) => s + o.montant, 0);
      const dep = mo.filter((o) => o.type === 'depense').reduce((s, o) => s + o.montant, 0);
      for (const c of COMPTES) bal[c] += sum(mo, c);
      row(m, money(rec), money(dep), money(rec - dep), money(bal.banque), money(bal.caisse), money(bal.banque + bal.caisse));
    });
    row();
  }

  // 4. opérations avec soldes après chaque ligne
  row('OPÉRATIONS');
  row('N° pièce', 'Date', 'Exercice', 'Type', 'Compte', 'Libellé', 'Catégorie', 'Moyen de paiement',
    'Recette', 'Dépense', 'Transfert', 'Solde banque', 'Solde caisse', 'Solde total', 'Chèque encaissé le', 'Note');
  for (const y of years) {
    const { ops, report } = byYear.get(y);
    const bal = { banque: report.banque.all, caisse: report.caisse.all };
    row('', `01/01/${y}`, y, 'Solde au 1er janvier', '', '', '', '', '', '', '',
      money(bal.banque), money(bal.caisse), money(bal.banque + bal.caisse), '', '');
    for (const o of ops) {
      for (const c of COMPTES) bal[c] += effectOn(o, c);
      const compte = o.type === 'transfert'
        ? `${NOM_COMPTE[o.compte]} -> ${NOM_COMPTE[o.compte === 'banque' ? 'caisse' : 'banque']}` : NOM_COMPTE[o.compte];
      const enc = o.moyen !== 'Chèque' ? '' : (o.encaisse ? frDate(o.date_encaissement) || 'Oui' : 'Non encaissé');
      row(o.id, frDate(o.date), y, NOM_TYPE[o.type], compte, o.libelle, o.categorie, o.moyen,
        o.type === 'recette' ? money(o.montant) : '', o.type === 'depense' ? money(o.montant) : '',
        o.type === 'transfert' ? money(o.montant) : '',
        money(bal.banque), money(bal.caisse), money(bal.banque + bal.caisse), enc, o.note);
    }
  }
  return rows.join('\r\n');
}

// ---------- routes ----------
async function handle(req, res) {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  const ip = req.socket.remoteAddress;

  if (!p.startsWith('/api/')) return serveStatic(req, res, p);

  const hasPassword = !!getSetting('password');

  if (p === '/api/me') {
    return send(res, 200, { setup: hasPassword, logged: hasPassword && isLogged(req), local: isLocal(req) });
  }

  if (p === '/api/setup' && req.method === 'POST') {
    if (hasPassword) return fail(res, 400, 'Mot de passe déjà défini');
    if (!isLocal(req)) return fail(res, 403, 'La première configuration doit se faire depuis le PC qui héberge l\'application (http://localhost:' + PORT + ')');
    const { password } = await readJson(req);
    if (!password || password.length < 8) return fail(res, 400, 'Mot de passe trop court (8 caractères minimum)');
    setSetting('password', hashPassword(password));
    newSession(res);
    return send(res, 200, { ok: true });
  }

  if (p === '/api/login' && req.method === 'POST') {
    if (isLocked(ip)) return fail(res, 429, 'Trop de tentatives, réessayez dans 15 minutes');
    const { password } = await readJson(req);
    if (!checkPassword(String(password || ''), getSetting('password'))) {
      noteFailure(ip);
      return fail(res, 401, 'Mot de passe incorrect');
    }
    failures.delete(ip);
    newSession(res);
    return send(res, 200, { ok: true });
  }

  // ---- tout ce qui suit nécessite d'être connecté ----
  if (!isLogged(req)) return fail(res, 401, 'Non connecté');

  if (p === '/api/logout' && req.method === 'POST') {
    db.prepare('DELETE FROM sessions WHERE token = ?').run(parseCookies(req).sid);
    res.setHeader('Set-Cookie', 'sid=; Path=/; Max-Age=0');
    return send(res, 200, { ok: true });
  }

  if (p === '/api/password' && req.method === 'POST') {
    const { current, next } = await readJson(req);
    if (!checkPassword(String(current || ''), getSetting('password'))) return fail(res, 400, 'Mot de passe actuel incorrect');
    if (!next || next.length < 8) return fail(res, 400, 'Nouveau mot de passe trop court (8 caractères minimum)');
    setSetting('password', hashPassword(next));
    db.exec('DELETE FROM sessions');
    newSession(res);
    return send(res, 200, { ok: true });
  }

  if (p === '/api/years') {
    const rows = db.prepare("SELECT DISTINCT substr(date,1,4) AS y FROM operations ORDER BY y").all();
    const years = new Set(rows.map((r) => Number(r.y)));
    years.add(new Date().getFullYear());
    if (getOpening()) years.add(getOpening().year);
    return send(res, 200, [...years].sort());
  }

  if (p === '/api/categories') {
    const rows = db.prepare(
      "SELECT type, categorie, COUNT(*) n FROM operations WHERE categorie <> '' GROUP BY type, categorie ORDER BY n DESC"
    ).all();
    return send(res, 200, rows);
  }

  if (p === '/api/operations' && req.method === 'GET') {
    const year = String(Number(url.searchParams.get('year')) || new Date().getFullYear());
    const ops = db.prepare('SELECT * FROM operations WHERE substr(date,1,4) = ? ORDER BY date DESC, id DESC').all(year);
    const { report, pendingAtEnd } = yearReport(year);
    return send(res, 200, {
      year: Number(year), report, opening: getOpening(), operations: ops, pendingAtEnd, locked: lockOf(year),
    });
  }

  // Clôture / réouverture d'un exercice
  if (p === '/api/lock' && req.method === 'POST') {
    const { year, locked } = await readJson(req);
    const y = Number(year);
    if (!Number.isInteger(y)) return fail(res, 400, 'Année invalide');
    const locks = getLocks();
    if (locked) {
      locks[y] = todayIso();
    } else {
      const later = Object.keys(locks).map(Number).filter((l) => l > y);
      if (later.length) return fail(res, 400, `Rouvrez d'abord l'exercice ${Math.max(...later)}`);
      // rouvrir y : on retire sa clôture ; les années antérieures clôturées à part le restent
      delete locks[y];
    }
    setSetting('locks', JSON.stringify(locks));
    return send(res, 200, { ok: true });
  }

  // Informations du compte rendu financier (nom de l'association, signataires, commentaire par année)
  if (p === '/api/report-info' && req.method === 'GET') {
    const year = Number(url.searchParams.get('year')) || new Date().getFullYear();
    return send(res, 200, {
      asso: getSetting('report_asso') || '',
      tresorier: getSetting('report_tresorier') || '',
      president: getSetting('report_president') || '',
      note: getSetting(`report_note_${year}`) || '',
    });
  }
  if (p === '/api/report-info' && req.method === 'POST') {
    const { year, field, value } = await readJson(req);
    const keys = { asso: 'report_asso', tresorier: 'report_tresorier', president: 'report_president' };
    let key = keys[field];
    if (field === 'note') key = `report_note_${Number(year)}`;
    if (!key || (field === 'note' && !Number.isInteger(Number(year)))) return fail(res, 400, 'Champ inconnu');
    setSetting(key, String(value ?? '').slice(0, 10000));
    return send(res, 200, { ok: true });
  }

  if (p === '/api/opening' && req.method === 'POST') {
    const b = await readJson(req);
    if (b.remove) {
      const cur = getOpening();
      if (cur && yearLocked(cur.year)) return fail(res, 403, 'Le solde de départ concerne un exercice clôturé : rouvrez-le d\'abord');
      db.prepare("DELETE FROM settings WHERE key = 'opening'").run();
      return send(res, 200, { ok: true });
    }
    const year = Number(b.year);
    if (!Number.isInteger(year) || year < 1900 || year > 2200) return fail(res, 400, 'Année invalide');
    const cur = getOpening();
    if (yearLocked(Math.min(year, cur ? cur.year : year))) {
      return fail(res, 403, 'Le solde de départ concerne un exercice clôturé : rouvrez-le d\'abord');
    }
    const val = { year };
    for (const c of COMPTES) {
      const raw = String(b[c] ?? '').replace(/\s/g, '').replace('€', '').replace(',', '.');
      const cents = raw === '' ? 0 : Math.round(Number(raw) * 100);
      if (!Number.isFinite(cents)) return fail(res, 400, `Montant ${c} invalide`);
      val[c] = cents;
    }
    setSetting('opening', JSON.stringify(val));
    return send(res, 200, { ok: true });
  }

  const lockedMsg = (y) => `L'exercice ${y} est clôturé : ses opérations ne peuvent plus être ajoutées, modifiées ou supprimées.`;

  if (p === '/api/operations' && req.method === 'POST') {
    const { errors, op } = validateOperation(await readJson(req));
    if (errors.length) return fail(res, 400, errors.join(', '));
    if (yearLocked(op.date.slice(0, 4))) return fail(res, 403, lockedMsg(op.date.slice(0, 4)));
    const r = db.prepare(
      'INSERT INTO operations(date,type,montant,compte,libelle,categorie,moyen,note,encaisse,date_encaissement) VALUES(?,?,?,?,?,?,?,?,?,?)'
    ).run(op.date, op.type, op.montant, op.compte, op.libelle, op.categorie, op.moyen, op.note, op.encaisse, op.date_encaissement);
    return send(res, 201, { id: Number(r.lastInsertRowid) });
  }

  const m = p.match(/^\/api\/operations\/(\d+)$/);
  const existingOp = m ? db.prepare('SELECT * FROM operations WHERE id = ?').get(Number(m[1])) : null;
  if (m && !existingOp) return fail(res, 404, 'Opération introuvable');

  if (m && req.method === 'PUT') {
    const { errors, op } = validateOperation(await readJson(req));
    if (errors.length) return fail(res, 400, errors.join(', '));
    for (const y of [existingOp.date.slice(0, 4), op.date.slice(0, 4)]) {
      if (yearLocked(y)) return fail(res, 403, lockedMsg(y));
    }
    db.prepare(
      "UPDATE operations SET date=?,type=?,montant=?,compte=?,libelle=?,categorie=?,moyen=?,note=?,encaisse=?,date_encaissement=?,updated_at=datetime('now') WHERE id=?"
    ).run(op.date, op.type, op.montant, op.compte, op.libelle, op.categorie, op.moyen, op.note, op.encaisse, op.date_encaissement, existingOp.id);
    return send(res, 200, { ok: true });
  }

  if (m && req.method === 'DELETE') {
    if (yearLocked(existingOp.date.slice(0, 4))) return fail(res, 403, lockedMsg(existingOp.date.slice(0, 4)));
    db.prepare('DELETE FROM operations WHERE id = ?').run(existingOp.id);
    return send(res, 200, { ok: true });
  }

  // Cocher / décocher « chèque encaissé » directement depuis la liste.
  // Autorisé même sur un exercice clôturé : un chèque de décembre peut passer en banque en janvier.
  const me = p.match(/^\/api\/operations\/(\d+)\/encaisse$/);
  if (me && req.method === 'POST') {
    const { encaisse, date } = await readJson(req);
    const op = db.prepare("SELECT * FROM operations WHERE id = ? AND moyen = 'Chèque'").get(Number(me[1]));
    if (!op) return fail(res, 404, 'Chèque introuvable');
    let dateEnc = null;
    if (encaisse) {
      dateEnc = date || todayIso();
      if (!isIsoDate(dateEnc)) return fail(res, 400, "Date d'encaissement invalide");
      if (dateEnc < op.date) return fail(res, 400, "La date d'encaissement est antérieure à la date du chèque");
    }
    // ne pas réécrire le rapprochement bancaire d'un exercice clôturé
    for (const d of [op.date_encaissement, dateEnc]) {
      if (d && yearLocked(d.slice(0, 4))) {
        return fail(res, 403, `Cet encaissement tombe dans l'exercice ${d.slice(0, 4)}, qui est clôturé.`);
      }
    }
    db.prepare("UPDATE operations SET encaisse=?, date_encaissement=?, updated_at=datetime('now') WHERE id=?")
      .run(encaisse ? 1 : 0, dateEnc, op.id);
    return send(res, 200, { ok: true });
  }

  if (p === '/api/export.csv') {
    const only = url.searchParams.get('year') ? Number(url.searchParams.get('year')) : null;
    const body = buildExport(only);
    res.writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="compta-${only || 'tout'}.csv"`,
    });
    return res.end('﻿' + body); // BOM pour qu'Excel lise bien les accents
  }

  // Restauration d'une sauvegarde (.db envoyé tel quel dans le corps de la requête)
  if (p === '/api/restore' && req.method === 'POST') {
    const tmp = path.join(DATA_DIR, `restauration-${Date.now()}.db`);
    try {
      const buf = await readRaw(req, 200 * 1024 * 1024);
      if (buf.subarray(0, 16).toString('latin1') !== 'SQLite format 3\0') {
        return fail(res, 400, "Ce fichier n'est pas une sauvegarde de Ma Compta (fichier .db attendu)");
      }
      fs.writeFileSync(tmp, buf);
      const r = restoreFrom(tmp);
      console.log(`Sauvegarde restaurée (${r.operations} opérations). Anciennes données copiées dans data/${r.safety}`);
      return send(res, 200, { ok: true, ...r });
    } catch (e) {
      return fail(res, 400, e.message.startsWith('Restauration') ? e.message : `Sauvegarde refusée : ${e.message}`);
    } finally {
      removeDbFiles(tmp);
    }
  }

  // Export de toutes les données au format de la version en ligne (Google Drive)
  if (p === '/api/export.json') {
    const notes = {};
    for (const r of db.prepare("SELECT key, value FROM settings WHERE key LIKE 'report_note_%'").all()) {
      notes[r.key.slice('report_note_'.length)] = r.value;
    }
    const operations = db.prepare('SELECT * FROM operations ORDER BY id').all();
    const out = {
      app: 'ma-compta', format: 1,
      nextId: Math.max(1, ...operations.map((o) => o.id + 1)),
      operations,
      settings: {
        opening: getOpening(), locks: getLocks(),
        report: {
          asso: getSetting('report_asso') || '', tresorier: getSetting('report_tresorier') || '',
          president: getSetting('report_president') || '', notes,
        },
      },
    };
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': `attachment; filename="compta-pour-version-en-ligne-${todayIso()}.json"`,
    });
    return res.end(JSON.stringify(out, null, 1));
  }

  if (p === '/api/backup') {
    const tmp = path.join(DATA_DIR, `backup-${Date.now()}.db`);
    db.prepare('VACUUM INTO ?').run(tmp);
    const data = fs.readFileSync(tmp);
    fs.unlinkSync(tmp);
    const stamp = new Date().toISOString().slice(0, 10);
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': `attachment; filename="compta-sauvegarde-${stamp}.db"`,
    });
    return res.end(data);
  }

  return fail(res, 404, 'Route inconnue');
}

http.createServer((req, res) => {
  handle(req, res).catch((e) => {
    console.error(e);
    if (!res.headersSent) fail(res, 400, e.message || 'Erreur');
  });
}).listen(PORT, HOST, () => {
  console.log(`Compta démarrée : http://localhost:${PORT}`);
  const nets = require('node:os').networkInterfaces();
  for (const list of Object.values(nets)) {
    for (const n of list || []) {
      if (n.family === 'IPv4' && !n.internal) console.log(`  depuis le réseau : http://${n.address}:${PORT}`);
    }
  }
});
