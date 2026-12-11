'use strict';
// =====================================================================================
// Couche de données de la version en ligne.
// Les données sont un fichier JSON sur le Google Drive du trésorier (ou dans le navigateur
// en mode démo). Ce fichier remplace le serveur de la version « PC » : il reproduit ses
// règles (validation, soldes, clôture, chèques…) et expose la même fonction api(chemin).
// =====================================================================================
const Store = (() => {
  const CFG = window.COMPTA_CONFIG || {};
  const SCOPE = 'https://www.googleapis.com/auth/drive.file'; // accès aux seuls fichiers ouverts avec l'appli
  const DRIVE = 'https://www.googleapis.com/drive/v3/files';
  const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';
  const META_FIELDS = 'id,name,version,modifiedTime,trashed,capabilities(canEdit)';
  const FILE_NAME = 'Ma Compta - données.json';
  const COMPTES = ['banque', 'caisse'];

  // mode démo : ?demo dans l'adresse (mémorisé pour l'onglet)
  if (new URLSearchParams(location.search).has('demo')) sessionStorage.setItem('compta-demo', '1');
  const DEMO = sessionStorage.getItem('compta-demo') === '1';
  const configured = CFG.clientId && !CFG.clientId.startsWith('A_REMPLIR');

  let data = null;   // contenu du fichier
  let file = null;   // { id, name, version, canEdit }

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

  // Vérifie et complète un contenu de fichier (fichier Drive, sauvegarde ou export de la version PC)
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

  // ---------- Google : chargement des scripts et connexion ----------
  const scripts = {};
  function loadScript(src) {
    scripts[src] ||= new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src; s.async = true; s.onload = resolve;
      s.onerror = () => reject(err('Impossible de joindre Google. Vérifiez la connexion internet.'));
      document.head.appendChild(s);
    });
    return scripts[src];
  }

  // le jeton est gardé pour l'onglet (passage vers la page du compte rendu), jamais au-delà
  function getToken() {
    const t = JSON.parse(sessionStorage.getItem('compta-token') || 'null');
    return t && t.exp > Date.now() ? t.value : null;
  }
  function setToken(value, expiresIn) {
    sessionStorage.setItem('compta-token', JSON.stringify({ value, exp: Date.now() + (expiresIn - 60) * 1000 }));
  }

  async function requestToken() {
    await loadScript('https://accounts.google.com/gsi/client');
    return new Promise((resolve, reject) => {
      const client = google.accounts.oauth2.initTokenClient({
        client_id: CFG.clientId,
        scope: SCOPE,
        callback: (r) => {
          if (r.error) return reject(err('Connexion Google refusée : ' + r.error));
          setToken(r.access_token, Number(r.expires_in) || 3600);
          resolve();
        },
        error_callback: (e) => reject(err(e.type === 'popup_closed'
          ? 'Fenêtre de connexion fermée.'
          : 'Connexion Google impossible (' + (e.message || e.type) + '). Autorisez les fenêtres pop-up pour ce site.')),
      });
      client.requestAccessToken({ prompt: '' });
    });
  }

  async function gfetch(url, opts = {}) {
    const token = getToken();
    if (!token) throw err('Votre session Google a expiré.', 'AUTH');
    const res = await fetch(url, { ...opts, headers: { ...(opts.headers || {}), Authorization: `Bearer ${token}` } });
    if (res.status === 401) {
      sessionStorage.removeItem('compta-token');
      throw err('Votre session Google a expiré.', 'AUTH');
    }
    if (!res.ok) {
      let msg = res.statusText;
      try { msg = (await res.json()).error.message; } catch { /* réponse non JSON */ }
      throw Object.assign(err('Google Drive : ' + msg), { status: res.status });
    }
    return res;
  }

  // ---------- fichier : Drive ou démo ----------
  const backend = DEMO ? {
    async meta() {
      return { id: 'demo', name: 'Démo (dans ce navigateur)', version: localStorage.getItem('compta-demo-version') || '0', canEdit: true };
    },
    async read() {
      const raw = localStorage.getItem('compta-demo-data');
      return raw ? JSON.parse(raw) : emptyData();
    },
    async write(content) {
      localStorage.setItem('compta-demo-data', JSON.stringify(content));
      const v = String(Number(localStorage.getItem('compta-demo-version') || '0') + 1);
      localStorage.setItem('compta-demo-version', v);
      return v;
    },
  } : {
    async meta(id = file.id) {
      const m = await (await gfetch(`${DRIVE}/${id}?fields=${META_FIELDS}&supportsAllDrives=true`)).json();
      if (m.trashed) throw err('Le fichier de données est dans la corbeille du Drive.', 'NOFILE');
      return { id: m.id, name: m.name, version: m.version, canEdit: !!(m.capabilities && m.capabilities.canEdit) };
    },
    async read(id = file.id) {
      return (await gfetch(`${DRIVE}/${id}?alt=media&supportsAllDrives=true`)).json();
    },
    async write(content) {
      const res = await gfetch(`${UPLOAD}/${file.id}?uploadType=media&fields=version&supportsAllDrives=true`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(content, null, 1),
      });
      return (await res.json()).version;
    },
    async create(content) {
      const boundary = 'compta' + Math.random().toString(36).slice(2);
      const body = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n`
        + JSON.stringify({ name: FILE_NAME, mimeType: 'application/json' })
        + `\r\n--${boundary}\r\nContent-Type: application/json\r\n\r\n`
        + JSON.stringify(content, null, 1) + `\r\n--${boundary}--`;
      const res = await gfetch(`${UPLOAD}?uploadType=multipart&fields=${META_FIELDS}`, {
        method: 'POST', headers: { 'Content-Type': `multipart/related; boundary=${boundary}` }, body,
      });
      return res.json();
    },
  };

  async function openFile(id) {
    const m = await backend.meta(id);
    const content = normalize(await backend.read(id));
    file = m;
    data = content;
    if (!DEMO) localStorage.setItem('compta-file', id);
  }

  // Enregistrement avec protection contre l'écrasement : si le fichier a changé depuis qu'on l'a
  // lu (autre appareil), on recharge au lieu d'écrire.
  let queue = Promise.resolve();
  function persist(draft) {
    const run = async () => {
      if (!file.canEdit) throw err('Vous avez accès à ce fichier en lecture seule.');
      const m = await backend.meta();
      if (m.version !== file.version) {
        data = normalize(await backend.read());
        file = m;
        window.dispatchEvent(new Event('compta:reloaded'));
        throw err('Le fichier a été modifié depuis un autre appareil. Les données viennent d\'être rechargées : '
          + 'vérifiez puis refaites votre modification.', 'CONFLICT');
      }
      file.version = await backend.write(draft);
      data = draft;
    };
    const p = queue.then(run, run);
    queue = p.catch(() => {});
    return p;
  }

  // ---------- démarrage, connexion, choix du fichier ----------
  // renvoie l'étape à afficher : 'config' | 'login' | 'file' | 'ready'
  async function init() {
    if (DEMO) { await openFile('demo'); return 'ready'; }
    if (!configured) return 'config';
    if (!getToken()) return 'login';
    return afterLogin();
  }
  async function afterLogin() {
    const id = localStorage.getItem('compta-file');
    if (!id) return 'file';
    try {
      await openFile(id);
      return 'ready';
    } catch (e) {
      if (e.code === 'AUTH') throw e;
      localStorage.removeItem('compta-file'); // fichier supprimé ou plus partagé : on en choisit un autre
      return 'file';
    }
  }
  async function login() {
    await requestToken();
    return afterLogin();
  }
  async function reconnect() {
    await requestToken();
  }
  async function createFile() {
    const m = await backend.create(emptyData());
    await openFile(m.id);
    return 'ready';
  }
  // sélecteur de fichiers Google (fichiers à moi et partagés avec moi)
  async function pickFile() {
    await loadScript('https://apis.google.com/js/api.js');
    await new Promise((resolve) => gapi.load('picker', resolve));
    const id = await new Promise((resolve) => {
      const mine = new google.picker.DocsView(google.picker.ViewId.DOCS).setMimeTypes('application/json').setOwnedByMe(true);
      const shared = new google.picker.DocsView(google.picker.ViewId.DOCS).setMimeTypes('application/json').setOwnedByMe(false);
      new google.picker.PickerBuilder()
        .addView(mine).addView(shared)
        .setOAuthToken(getToken()).setDeveloperKey(CFG.apiKey).setAppId(CFG.appId)
        .setLocale('fr').setTitle('Choisir le fichier « Ma Compta - données »')
        .setCallback((r) => {
          if (r.action === google.picker.Action.PICKED) resolve(r.docs[0].id);
          if (r.action === google.picker.Action.CANCEL) resolve(null);
        })
        .build().setVisible(true);
    });
    if (!id) return 'file';
    await openFile(id);
    return 'ready';
  }
  function signOut() {
    const t = getToken();
    sessionStorage.removeItem('compta-token');
    sessionStorage.removeItem('compta-demo');
    if (t && window.google && google.accounts) google.accounts.oauth2.revoke(t, () => {});
  }
  function forgetFile() {
    localStorage.removeItem('compta-file');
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
    init, login, reconnect, createFile, pickFile, signOut, forgetFile,
    api, downloadBackup, restore, downloadExport,
    get demo() { return DEMO; },
    get readOnly() { return !!file && !file.canEdit; },
    get fileName() { return file ? file.name : ''; },
  };
})();
