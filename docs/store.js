'use strict';
// =====================================================================================
// Couche de données de la version en ligne.
// Les données sont un document JSON rangé dans une petite base Supabase (une seule ligne
// de la table « compta »), ou dans le navigateur en mode démo. Ce fichier remplace le
// serveur de la version « PC » : il reproduit ses règles (validation, soldes, clôture,
// chèques…) et expose la même fonction api(chemin).
// =====================================================================================
const Store = (() => {
  const CFG = window.COMPTA_CONFIG || {};
  const URL_BASE = String(CFG.supabaseUrl || '').replace(/\/+$/, '');
  const KEY = CFG.supabaseKey || '';
  const COMPTES = ['banque', 'caisse'];

  // mode démo : ?demo dans l'adresse (mémorisé pour l'onglet)
  if (new URLSearchParams(location.search).has('demo')) sessionStorage.setItem('compta-demo', '1');
  const DEMO = sessionStorage.getItem('compta-demo') === '1';
  const configured = /^https:\/\//.test(URL_BASE) && KEY && !KEY.startsWith('A_REMPLIR');

  let data = null;   // contenu des données
  let file = null;   // { name, version, canEdit }

  // ---------- utilitaires ----------
  const todayIso = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  const isIsoDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d || '') && !isNaN(Date.parse(d));
  const clone = (x) => JSON.parse(JSON.stringify(x));
  const nowIso = () => new Date().toISOString().slice(0, 19).replace('T', ' ');
  const err = (msg, code) => Object.assign(new Error(msg), { code });

  function emptyData() {
    return {
      app: 'ma-compta', format: 1, nextId: 1, operations: [],
      settings: { opening: null, locks: {}, report: { asso: '', tresorier: '', president: '', notes: {} } },
    };
  }

  // Vérifie et complète des données (base en ligne, sauvegarde ou export de la version PC)
  function normalize(d) {
    if (!d || d.app !== 'ma-compta' || !Array.isArray(d.operations)) {
      throw err("Ce fichier n'est pas un fichier de données Ma Compta.");
    }
    const out = emptyData();
    out.operations = d.operations.map((o) => ({
      id: Number(o.id), date: String(o.date), type: o.type, montant: Number(o.montant),
      compte: o.compte || (o.moyen === 'Espèces' ? 'caisse' : 'banque'),
      libelle: o.libelle || '', categorie: o.categorie || '', moyen: o.moyen || '', note: o.note || '',
      encaisse: o.encaisse === 0 || o.encaisse === false ? 0 : 1,
      date_encaissement: o.date_encaissement || null,
      created_at: o.created_at || nowIso(), updated_at: o.updated_at || nowIso(),
    }));
    for (const o of out.operations) {
      if (!Number.isInteger(o.id) || !isIsoDate(o.date) || !['recette', 'depense', 'transfert'].includes(o.type)
          || !Number.isInteger(o.montant) || !COMPTES.includes(o.compte)) {
        throw err(`Opération invalide dans le fichier (n° ${o.id}).`);
      }
    }
    out.nextId = Math.max(Number(d.nextId) || 1, ...out.operations.map((o) => o.id + 1));
    const s = d.settings || {};
    out.settings.opening = s.opening || null;
    out.settings.locks = s.locks || {};
    out.settings.report = { ...out.settings.report, ...(s.report || {}), notes: { ...((s.report || {}).notes || {}) } };
    return out;
  }

  // ---------- Supabase : connexion (email + mot de passe) ----------
  // La session est gardée dans ce navigateur (jeton renouvelé automatiquement) jusqu'à « Se déconnecter ».
  const SESSION_KEY = 'compta-session';
  const getSession = () => JSON.parse(localStorage.getItem(SESSION_KEY) || 'null');
  function setSession(r) {
    const s = {
      access_token: r.access_token, refresh_token: r.refresh_token,
      exp: Date.now() + ((Number(r.expires_in) || 3600) - 60) * 1000,
      email: (r.user && r.user.email) || (getSession() || {}).email || '',
    };
    localStorage.setItem(SESSION_KEY, JSON.stringify(s));
    return s;
  }
  const clearSession = () => localStorage.removeItem(SESSION_KEY);

  async function netFetch(url, opts) {
    try { return await fetch(url, opts); } catch {
      throw err('Impossible de joindre la base de données. Vérifiez la connexion internet.');
    }
  }
  async function errorText(res) {
    try {
      const j = await res.json();
      return j.msg || j.message || j.error_description || j.error || res.statusText;
    } catch { return res.statusText; }
  }

  // appels au service de connexion de Supabase
  async function auth(path, body, accessToken) {
    const headers = { apikey: KEY, 'Content-Type': 'application/json' };
    if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
    const res = await netFetch(`${URL_BASE}/auth/v1/${path}`, {
      method: path === 'user' ? 'PUT' : 'POST', headers, body: JSON.stringify(body || {}),
    });
    if (!res.ok) throw Object.assign(err(await errorText(res)), { status: res.status });
    return res.status === 204 ? null : res.json().catch(() => null);
  }

  let refreshing = null;
  function refresh() {
    const s = getSession();
    if (!s || !s.refresh_token) return Promise.reject(err('Votre session a expiré.', 'AUTH'));
    refreshing ||= auth('token?grant_type=refresh_token', { refresh_token: s.refresh_token })
      .then(setSession)
      .catch((e) => {
        if (!e.status) throw e; // réseau coupé : on garde la session
        clearSession();
        throw err('Votre session a expiré.', 'AUTH');
      })
      .finally(() => { refreshing = null; });
    return refreshing;
  }
  async function accessToken() {
    const s = getSession();
    if (!s) throw err('Votre session a expiré.', 'AUTH');
    return s.exp > Date.now() ? s.access_token : (await refresh()).access_token;
  }

  // appels à la base (API REST de Supabase), avec un nouvel essai si le jeton vient d'expirer
  async function db(path, opts = {}, retry = true) {
    const res = await netFetch(`${URL_BASE}/rest/v1/${path}`, {
      method: opts.method || 'GET',
      headers: {
        apikey: KEY, Authorization: `Bearer ${await accessToken()}`,
        'Content-Type': 'application/json', Prefer: 'return=representation',
      },
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    });
    if (res.status === 401 && retry) { await refresh(); return db(path, opts, false); }
    if (res.status === 401) { clearSession(); throw err('Votre session a expiré.', 'AUTH'); }
    if (!res.ok) throw Object.assign(err('Base de données : ' + await errorText(res)), { status: res.status });
    return res.json();
  }

  // ---------- données : base Supabase ou démo ----------
  // write() renvoie la nouvelle version, ou null si les données ont changé entre-temps
  const backend = DEMO ? {
    async open() { return { ...(await this.read()), name: 'Démo (dans ce navigateur)', canEdit: true }; },
    async read() {
      const raw = localStorage.getItem('compta-demo-data');
      return { version: localStorage.getItem('compta-demo-version') || '0', content: raw ? JSON.parse(raw) : emptyData() };
    },
    async write(content, version) {
      if ((localStorage.getItem('compta-demo-version') || '0') !== version) return null;
      localStorage.setItem('compta-demo-data', JSON.stringify(content));
      const v = String(Number(version) + 1);
      localStorage.setItem('compta-demo-version', v);
      return v;
    },
  } : {
    async open() {
      const roles = await db('membres?select=role');
      if (!roles.length) {
        throw err(`Le compte ${getSession().email} n'a pas encore accès aux comptes de l'association. `
          + 'Le trésorier doit l\'ajouter dans la table « membres » de Supabase.', 'NOACCESS');
      }
      return { ...(await this.read()), name: getSession().email, canEdit: roles[0].role === 'editeur' };
    },
    async read() {
      const rows = await db('compta?id=eq.1&select=data,version');
      if (!rows.length) {
        throw err('La base ne contient pas encore de données : lancez le script d\'installation '
          + '(GUIDE-EN-LIGNE.md, étape 2).', 'NOACCESS');
      }
      return { version: String(rows[0].version), content: rows[0].data };
    },
    async write(content, version) {
      const rows = await db(`compta?id=eq.1&version=eq.${Number(version)}`, {
        method: 'PATCH',
        body: { data: content, version: Number(version) + 1, updated_at: new Date().toISOString(), updated_by: getSession().email },
      });
      return rows.length ? String(rows[0].version) : null;
    },
  };

  async function open() {
    const r = await backend.open();
    data = normalize(r.content);
    file = { name: r.name, version: r.version, canEdit: r.canEdit };
  }

  // Enregistrement avec protection contre l'écrasement : l'écriture n'a lieu que si les données
  // n'ont pas changé depuis qu'on les a lues (autre appareil) ; sinon on recharge et on prévient.
  let queue = Promise.resolve();
  function persist(draft) {
    const run = async () => {
      if (!file.canEdit) throw err('Vous avez accès aux comptes en lecture seule.');
      const v = await backend.write(draft, file.version);
      if (v !== null) { file.version = v; data = draft; return; }
      const r = await backend.read();
      data = normalize(r.content);
      file.version = r.version;
      window.dispatchEvent(new Event('compta:reloaded'));
      throw err('Les données ont été modifiées depuis un autre appareil. Elles viennent d\'être rechargées : '
        + 'vérifiez puis refaites votre modification.', 'CONFLICT');
    };
    const p = queue.then(run, run);
    queue = p.catch(() => {});
    return p;
  }

  // ---------- démarrage et connexion ----------
  // Lien reçu par email (invitation ou mot de passe oublié) : il ouvre le site avec un jeton
  // dans l'adresse ; on garde la session et on fait choisir un mot de passe.
  let mustSetPassword = false;
  function readLinkFromEmail() {
    const h = new URLSearchParams(location.hash.slice(1));
    if (!h.get('access_token') && !h.get('error_description')) return;
    history.replaceState(null, '', location.pathname + location.search);
    if (h.get('error_description')) {
      throw err('Ce lien est invalide ou a expiré (' + h.get('error_description').replace(/\+/g, ' ')
        + '). Demandez un nouveau lien.', 'LINK');
    }
    let email = '';
    try {
      const payload = h.get('access_token').split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
      email = JSON.parse(decodeURIComponent(escape(atob(payload)))).email || '';
    } catch { /* jeton illisible : l'email sera vide */ }
    setSession({ access_token: h.get('access_token'), refresh_token: h.get('refresh_token'), expires_in: h.get('expires_in'), user: { email } });
    mustSetPassword = ['invite', 'recovery', 'signup', 'magiclink'].includes(h.get('type'));
  }

  // renvoie l'étape à afficher : 'config' | 'login' | 'password' | 'ready'
  async function init() {
    if (DEMO) { await open(); return 'ready'; }
    if (!configured) return 'config';
    readLinkFromEmail();
    if (!getSession()) return 'login';
    if (mustSetPassword) return 'password';
    await open();
    return 'ready';
  }
  async function login(email, password) {
    if (!email || !password) throw err('Indiquez votre email et votre mot de passe.');
    try {
      setSession(await auth('token?grant_type=password', { email: email.trim(), password }));
    } catch (e) {
      if (e.status === 400) throw err('Email ou mot de passe incorrect.');
      throw e;
    }
    await open();
    return 'ready';
  }
  async function setPassword(password) {
    if (String(password || '').length < 8) throw err('Le mot de passe doit faire au moins 8 caractères.');
    await auth('user', { password }, await accessToken());
    mustSetPassword = false;
    if (!file) await open();
    return 'ready';
  }
  async function forgotPassword(email) {
    if (!/\S+@\S+/.test(email || '')) throw err('Indiquez d\'abord votre adresse email.');
    const back = location.origin + location.pathname;
    await auth(`recover?redirect_to=${encodeURIComponent(back)}`, { email: email.trim() });
  }
  function signOut() {
    const s = getSession();
    clearSession();
    sessionStorage.removeItem('compta-demo');
    if (s && !DEMO && configured) auth('logout', {}, s.access_token).catch(() => {});
  }

  // ---------- règles de gestion (identiques à la version PC) ----------
  function effectOn(o, compte) {
    if (o.type === 'transfert') return o.compte === compte ? -o.montant : o.montant;
    if (o.compte !== compte) return 0;
    return o.type === 'recette' ? o.montant : -o.montant;
  }

  function getOpening(d = data) { return d.settings.opening; }

  // Clôturer une année verrouille aussi les années antérieures (elles déterminent ses soldes d'ouverture).
  function lockOf(y, d = data) {
    const locks = d.settings.locks;
    const k = Object.keys(locks).map(Number).filter((l) => l >= Number(y)).sort((a, b) => a - b)[0];
    return k === undefined ? null : { year: k, date: locks[k] };
  }
  const yearLocked = (y, d) => !!lockOf(y, d);

  // soldes au 1er janvier par compte + chèques non encaissés au 31/12
  function yearReport(year, d = data) {
    const opening = getOpening(d);
    const withOpening = opening && opening.year <= Number(year);
    const from = withOpening ? `${opening.year}-01-01` : '0000-01-01';
    const base = withOpening ? opening : { banque: 0, caisse: 0 };
    const before = d.operations.filter((o) => o.date >= from && o.date < `${year}-01-01`);
    const report = {};
    for (const c of COMPTES) {
      report[c] = {
        all: base[c] + before.reduce((s, o) => s + effectOn(o, c), 0),
        cleared: base[c] + before.filter((o) => o.encaisse).reduce((s, o) => s + effectOn(o, c), 0),
      };
    }
    const end = `${year}-12-31`;
    const pendingAtEnd = d.operations
      .filter((o) => o.moyen === 'Chèque' && o.date >= from && o.date <= end
        && (!o.encaisse || (o.date_encaissement && o.date_encaissement > end)))
      .sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);
    return { report, pendingAtEnd: clone(pendingAtEnd) };
  }

  function validateOperation(b) {
    const errors = [];
    if (!isIsoDate(b.date)) errors.push('date invalide');
    if (!['recette', 'depense', 'transfert'].includes(b.type)) errors.push('type invalide');
    const montant = Math.round(Number(String(b.montant).replace(',', '.')) * 100);
    if (!Number.isFinite(montant) || montant <= 0) errors.push('montant invalide (doit être > 0)');
    const str = (v, max) => String(v ?? '').trim().slice(0, max);
    const transfert = b.type === 'transfert';
    const moyen = transfert ? '' : str(b.moyen, 40);
    const compte = b.compte === undefined || b.compte === '' ? (moyen === 'Espèces' ? 'caisse' : 'banque') : b.compte;
    if (!COMPTES.includes(compte)) errors.push('compte invalide');
    const encaisse = moyen !== 'Chèque' ? 1 : (b.encaisse === undefined ? 0 : (b.encaisse ? 1 : 0));
    let dateEnc = null;
    if (moyen === 'Chèque' && encaisse) {
      dateEnc = b.date_encaissement || todayIso();
      if (!isIsoDate(dateEnc)) errors.push("date d'encaissement invalide");
      else if (isIsoDate(b.date) && dateEnc < b.date) errors.push("la date d'encaissement est antérieure à la date du chèque");
    }
    if (errors.length) throw err(errors.join(', '));
    return {
      date: b.date, type: b.type, montant, compte,
      libelle: str(b.libelle, 200), categorie: transfert ? '' : str(b.categorie, 80),
      moyen, note: str(b.note, 1000), encaisse, date_encaissement: dateEnc,
    };
  }

  const lockedMsg = (y) => `L'exercice ${y} est clôturé : ses opérations ne peuvent plus être ajoutées, modifiées ou supprimées.`;

  // ---------- « api » : mêmes chemins que le serveur de la version PC ----------
  async function api(path, opts = {}) {
    const url = new URL(path, location.href);
    const p = url.pathname.replace(/^.*\/api\//, '/api/');
    const method = opts.method || 'GET';
    const b = opts.body || {};
    if (!data) throw err('Données non chargées.', 'AUTH');

    if (p === '/api/me') return { readOnly: !file.canEdit, fileName: file.name, demo: DEMO };

    if (p === '/api/years') {
      const years = new Set(data.operations.map((o) => Number(o.date.slice(0, 4))));
      years.add(new Date().getFullYear());
      if (getOpening()) years.add(getOpening().year);
      return [...years].sort();
    }

    if (p === '/api/categories') {
      const m = new Map();
      for (const o of data.operations) {
        if (!o.categorie) continue;
        const k = o.type + '\u0000' + o.categorie;
        m.set(k, (m.get(k) || 0) + 1);
      }
      return [...m.entries()].map(([k, n]) => ({ type: k.split('\u0000')[0], categorie: k.split('\u0000')[1], n }))
        .sort((a, b2) => b2.n - a.n);
    }

    if (p === '/api/operations' && method === 'GET') {
      const year = String(Number(url.searchParams.get('year')) || new Date().getFullYear());
      const ops = data.operations.filter((o) => o.date.slice(0, 4) === year)
        .sort((a, b2) => b2.date.localeCompare(a.date) || b2.id - a.id);
      const { report, pendingAtEnd } = yearReport(year);
      return { year: Number(year), report, opening: clone(getOpening()), operations: clone(ops), pendingAtEnd, locked: lockOf(year) };
    }

    if (p === '/api/report-info' && method === 'GET') {
      const year = Number(url.searchParams.get('year')) || new Date().getFullYear();
      const r = data.settings.report;
      return { asso: r.asso, tresorier: r.tresorier, president: r.president, note: r.notes[year] || '', readOnly: !file.canEdit };
    }

    // ---- écritures ----
    const draft = clone(data);
    const ok = async (result = { ok: true }) => { await persist(draft); return result; };

    if (p === '/api/report-info' && method === 'POST') {
      const value = String(b.value ?? '').slice(0, 10000);
      if (['asso', 'tresorier', 'president'].includes(b.field)) draft.settings.report[b.field] = value;
      else if (b.field === 'note' && Number.isInteger(Number(b.year))) draft.settings.report.notes[Number(b.year)] = value;
      else throw err('Champ inconnu');
      return ok();
    }

    if (p === '/api/lock' && method === 'POST') {
      const y = Number(b.year);
      if (!Number.isInteger(y)) throw err('Année invalide');
      const locks = draft.settings.locks;
      if (b.locked) locks[y] = todayIso();
      else {
        const later = Object.keys(locks).map(Number).filter((l) => l > y);
        if (later.length) throw err(`Rouvrez d'abord l'exercice ${Math.max(...later)}`);
        delete locks[y];
      }
      return ok();
    }

    if (p === '/api/opening' && method === 'POST') {
      const cur = getOpening(draft);
      if (b.remove) {
        if (cur && yearLocked(cur.year, draft)) throw err('Le solde de départ concerne un exercice clôturé : rouvrez-le d\'abord');
        draft.settings.opening = null;
        return ok();
      }
      const year = Number(b.year);
      if (!Number.isInteger(year) || year < 1900 || year > 2200) throw err('Année invalide');
      if (yearLocked(Math.min(year, cur ? cur.year : year), draft)) {
        throw err('Le solde de départ concerne un exercice clôturé : rouvrez-le d\'abord');
      }
      const val = { year };
      for (const c of COMPTES) {
        const raw = String(b[c] ?? '').replace(/\s/g, '').replace('€', '').replace(',', '.');
        const cents = raw === '' ? 0 : Math.round(Number(raw) * 100);
        if (!Number.isFinite(cents)) throw err(`Montant ${c} invalide`);
        val[c] = cents;
      }
      draft.settings.opening = val;
      return ok();
    }

    if (p === '/api/operations' && method === 'POST') {
      const op = validateOperation(b);
      if (yearLocked(op.date.slice(0, 4), draft)) throw err(lockedMsg(op.date.slice(0, 4)));
      const id = draft.nextId++;
      draft.operations.push({ id, ...op, created_at: nowIso(), updated_at: nowIso() });
      return ok({ id });
    }

    const m = p.match(/^\/api\/operations\/(\d+)(\/encaisse)?$/);
    if (m) {
      const idx = draft.operations.findIndex((o) => o.id === Number(m[1]));
      if (idx < 0) throw err('Opération introuvable');
      const existing = draft.operations[idx];

      if (m[2] && method === 'POST') {
        // encaissement d'un chèque : possible même sur un exercice clôturé
        if (existing.moyen !== 'Chèque') throw err('Chèque introuvable');
        let dateEnc = null;
        if (b.encaisse) {
          dateEnc = b.date || todayIso();
          if (!isIsoDate(dateEnc)) throw err("Date d'encaissement invalide");
          if (dateEnc < existing.date) throw err("La date d'encaissement est antérieure à la date du chèque");
        }
        for (const d of [existing.date_encaissement, dateEnc]) {
          if (d && yearLocked(d.slice(0, 4), draft)) throw err(`Cet encaissement tombe dans l'exercice ${d.slice(0, 4)}, qui est clôturé.`);
        }
        Object.assign(existing, { encaisse: b.encaisse ? 1 : 0, date_encaissement: dateEnc, updated_at: nowIso() });
        return ok();
      }
      if (!m[2] && method === 'PUT') {
        const op = validateOperation(b);
        for (const y of [existing.date.slice(0, 4), op.date.slice(0, 4)]) {
          if (yearLocked(y, draft)) throw err(lockedMsg(y));
        }
        draft.operations[idx] = { ...existing, ...op, updated_at: nowIso() };
        return ok();
      }
      if (!m[2] && method === 'DELETE') {
        if (yearLocked(existing.date.slice(0, 4), draft)) throw err(lockedMsg(existing.date.slice(0, 4)));
        draft.operations.splice(idx, 1);
        return ok();
      }
    }
    throw err('Action inconnue : ' + method + ' ' + p);
  }

  // ---------- sauvegarde / restauration / export ----------
  function download(name, content, type) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([content], { type }));
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }

  function downloadBackup() {
    download(`compta-sauvegarde-${todayIso()}.json`, JSON.stringify(data, null, 1), 'application/json');
  }

  // remplace toutes les données par celles d'un fichier (sauvegarde ou export de la version PC)
  async function restore(text) {
    let parsed;
    try { parsed = JSON.parse(text); } catch { throw err("Ce fichier n'est pas un fichier de données Ma Compta (.json attendu)."); }
    const draft = normalize(parsed);
    await persist(draft);
    return { operations: draft.operations.length };
  }

  const csvCell = (v) => {
    const s = String(v ?? '');
    return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const MOIS = ['Janvier', 'Février', 'Mars', 'Avril', 'Mai', 'Juin', 'Juillet', 'Août', 'Septembre', 'Octobre', 'Novembre', 'Décembre'];
  const NOM_COMPTE = { banque: 'Banque', caisse: 'Caisse' };
  const NOM_TYPE = { recette: 'Recette', depense: 'Dépense', transfert: 'Transfert' };
  const money = (c) => (c / 100).toFixed(2).replace('.', ',');
  const frDate = (d) => (d ? d.split('-').reverse().join('/') : '');

  // Export CSV pour Excel : synthèse, catégories, mois par mois (une année), opérations avec soldes
  function buildExport(only) {
    const rows = [];
    const row = (...cells) => rows.push(cells.map(csvCell).join(';'));
    const sum = (ops, c) => ops.reduce((s, o) => s + effectOn(o, c), 0);
    let years;
    if (only) years = [only];
    else {
      const set = new Set(data.operations.map((o) => Number(o.date.slice(0, 4))));
      if (getOpening()) set.add(getOpening().year);
      years = [...set].sort((a, b) => a - b);
    }
    const byYear = new Map(years.map((y) => [y, {
      ops: data.operations.filter((o) => o.date.slice(0, 4) === String(y)).sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id),
      ...yearReport(y),
    }]));

    row('Ma Compta - export comptable', data.settings.report.asso || '');
    row('Exercice', only ? `du 01/01/${only} au 31/12/${only}` : 'Toutes les années');
    row('Édité le', frDate(todayIso()));
    row('Montants en euros. Comptabilité de trésorerie (recettes et dépenses).');
    row();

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

    row('RECETTES ET DÉPENSES PAR CATÉGORIE');
    row('Type', 'Catégorie', ...years.map(String));
    for (const type of ['recette', 'depense']) {
      const cats = new Map();
      for (const y of years) {
        for (const o of byYear.get(y).ops) {
          if (o.type !== type) continue;
          const k = o.categorie || 'Sans catégorie';
          if (!cats.has(k)) cats.set(k, {});
          cats.get(k)[y] = (cats.get(k)[y] || 0) + o.montant;
        }
      }
      for (const n of [...cats.keys()].sort((a, b) => a.localeCompare(b, 'fr'))) {
        row(NOM_TYPE[type], n, ...years.map((y) => money(cats.get(n)[y] || 0)));
      }
      row(`Total ${type === 'recette' ? 'recettes' : 'dépenses'}`, '',
        ...years.map((y) => money(byYear.get(y).ops.filter((o) => o.type === type).reduce((s, o) => s + o.montant, 0))));
    }
    row();

    if (only) {
      const { ops, report } = byYear.get(only);
      row('MOIS PAR MOIS');
      row('Mois', 'Recettes', 'Dépenses', 'Résultat', 'Banque fin de mois', 'Caisse fin de mois', 'Total fin de mois');
      const bal = { banque: report.banque.all, caisse: report.caisse.all };
      MOIS.forEach((mo, i) => {
        const list = ops.filter((o) => Number(o.date.slice(5, 7)) === i + 1);
        const rec = list.filter((o) => o.type === 'recette').reduce((s, o) => s + o.montant, 0);
        const dep = list.filter((o) => o.type === 'depense').reduce((s, o) => s + o.montant, 0);
        for (const c of COMPTES) bal[c] += sum(list, c);
        row(mo, money(rec), money(dep), money(rec - dep), money(bal.banque), money(bal.caisse), money(bal.banque + bal.caisse));
      });
      row();
    }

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

  function downloadExport(only) {
    download(`compta-${only || 'tout'}.csv`, '﻿' + buildExport(only), 'text/csv;charset=utf-8');
  }

  return {
    init, login, setPassword, forgotPassword, signOut,
    api, downloadBackup, restore, downloadExport,
    get demo() { return DEMO; },
    get readOnly() { return !!file && !file.canEdit; },
    get userName() { return file ? file.name : ''; },
  };
})();
