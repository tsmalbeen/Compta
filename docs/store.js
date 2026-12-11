'use strict';
// =====================================================================================
// Couche de données de la version en ligne.
// Les données sont un document JSON rangé dans une petite base Supabase (une ligne de la
// table « comptas » par compta), ou dans le navigateur en mode démo. Ce fichier remplace le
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

  // ---------- Supabase : comptes utilisateurs (email + mot de passe) ----------
  // La session est gardée dans ce navigateur (jeton renouvelé automatiquement) jusqu'à « Se déconnecter ».
  const SESSION_KEY = 'compta-session';
  const CURRENT_KEY = 'compta-courante';
  const getSession = () => JSON.parse(localStorage.getItem(SESSION_KEY) || 'null');
  function jwtPayload(t) {
    try {
      const p = String(t).split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
      return JSON.parse(decodeURIComponent(escape(atob(p))));
    } catch { return {}; }
  }
  function setSession(r) {
    const p = jwtPayload(r.access_token);
    const s = {
      access_token: r.access_token, refresh_token: r.refresh_token,
      exp: Date.now() + ((Number(r.expires_in) || 3600) - 60) * 1000,
      email: (r.user && r.user.email) || p.email || '',
      uid: (r.user && r.user.id) || p.sub || '',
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
  // messages de Supabase les plus courants, en français
  function frAuthError(msg) {
    const m = String(msg || '');
    if (/already registered|already been registered|already exists/i.test(m)) return 'Un compte existe déjà avec cet email : connectez-vous (ou « Mot de passe oublié ? »).';
    if (/email not confirmed/i.test(m)) return 'Cet email n\'est pas encore confirmé : ouvrez le lien reçu par email lors de la création du compte.';
    if (/rate limit|too many|security purposes/i.test(m)) return 'Trop de demandes en peu de temps : réessayez dans quelques minutes.';
    if (/password should be|weak password|at least/i.test(m)) return 'Mot de passe trop faible : au moins 8 caractères, en mélangeant lettres et chiffres.';
    if (/invalid.*email|email.*invalid/i.test(m)) return 'Adresse email invalide.';
    if (/signups not allowed|signup.*disabled/i.test(m)) return 'La création de comptes est désactivée sur cette application.';
    return m;
  }

  // appels au service de connexion de Supabase
  async function auth(path, body, accessToken) {
    const headers = { apikey: KEY, 'Content-Type': 'application/json' };
    if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
    const res = await netFetch(`${URL_BASE}/auth/v1/${path}`, {
      method: path === 'user' ? 'PUT' : 'POST', headers, body: JSON.stringify(body || {}),
    });
    if (!res.ok) throw Object.assign(err(frAuthError(await errorText(res))), { status: res.status });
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
    const headers = {
      apikey: KEY, Authorization: `Bearer ${await accessToken()}`,
      'Content-Type': 'application/json', Prefer: 'return=representation',
    };
    if (opts.prefer) headers.Prefer += ',' + opts.prefer;
    const res = await netFetch(`${URL_BASE}/rest/v1/${path}`, {
      method: opts.method || 'GET', headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    });
    if (res.status === 401 && retry) { await refresh(); return db(path, opts, false); }
    if (res.status === 401) { clearSession(); throw err('Votre session a expiré.', 'AUTH'); }
    if (!res.ok) {
      const m = await errorText(res);
      if (/row-level security/i.test(m)) throw err('Action refusée : vous n\'avez pas les droits nécessaires (10 comptas maximum par compte).');
      throw Object.assign(err('Base de données : ' + m), { status: res.status });
    }
    return res.status === 204 ? null : res.json();
  }

  // ---------- comptas : base Supabase ou démo ----------
  // file = { id, nom, role, version, canEdit } ; write() renvoie la nouvelle version, ou null si
  // les données ont changé entre-temps (autre appareil).
  const ROLES = { proprietaire: 'propriétaire', editeur: 'éditeur', lecteur: 'lecteur' };
  const backend = DEMO ? {
    async list() { return [{ id: 'demo', nom: 'Démo (dans ce navigateur)', role: 'proprietaire' }]; },
    async open() { return { id: 'demo', nom: 'Démo (dans ce navigateur)', role: 'proprietaire', ...(await this.read()) }; },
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
    async list() { return db('rpc/mes_comptas', { method: 'POST', body: {} }); },
    async open(id) {
      const list = await this.list();
      const meta = list.find((c) => String(c.id) === String(id));
      if (!meta) throw err('Cette compta n\'existe plus ou n\'est plus partagée avec vous.', 'NOCOMPTA');
      return { id: meta.id, nom: meta.nom, role: meta.role, ...(await this.read(meta.id)) };
    },
    async read(id = file.id) {
      const rows = await db(`comptas?id=eq.${Number(id)}&select=data,version`);
      if (!rows.length) throw err('Cette compta n\'existe plus ou n\'est plus partagée avec vous.', 'NOCOMPTA');
      return { version: String(rows[0].version), content: rows[0].data };
    },
    async write(content, version) {
      const rows = await db(`comptas?id=eq.${Number(file.id)}&version=eq.${Number(version)}&select=version`, {
        method: 'PATCH',
        body: { data: content, version: Number(version) + 1, updated_at: new Date().toISOString(), updated_by: getSession().email },
      });
      return rows.length ? String(rows[0].version) : null;
    },
  };

  async function openCompta(id) {
    const r = await backend.open(id);
    data = normalize(r.content);
    file = { id: r.id, nom: r.nom, role: r.role, version: r.version, canEdit: r.role === 'proprietaire' || r.role === 'editeur' };
    if (!DEMO) localStorage.setItem(CURRENT_KEY, String(r.id));
    return 'ready';
  }

  // Enregistrement avec protection contre l'écrasement : l'écriture n'a lieu que si les données
  // n'ont pas changé depuis qu'on les a lues (autre appareil) ; sinon on recharge et on prévient.
  let queue = Promise.resolve();
  function persist(draft) {
    const run = async () => {
      if (!file.canEdit) throw err('Vous avez accès à cette compta en lecture seule.');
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

  // ---------- choix, création, partage des comptas ----------
  async function listComptas() {
    return (await backend.list()).map((c) => ({ ...c, roleLabel: ROLES[c.role] || c.role }));
  }
  async function createCompta(nom) {
    nom = String(nom || '').trim();
    if (!nom) throw err('Donnez un nom à la compta (par exemple le nom de l\'association).');
    if (nom.length > 100) throw err('Nom trop long (100 caractères maximum).');
    const rows = await db('comptas?select=id', { method: 'POST', body: { nom, data: emptyData() } });
    return openCompta(rows[0].id);
  }
  function ownerOnly() {
    if (DEMO) throw err('En mode démo, il n\'y a ni partage ni comptes.');
    if (!file || file.role !== 'proprietaire') throw err('Seul le propriétaire de la compta peut faire cela.');
  }
  async function renameCompta(nom) {
    ownerOnly();
    nom = String(nom || '').trim();
    if (!nom || nom.length > 100) throw err('Nom invalide (1 à 100 caractères).');
    await db(`comptas?id=eq.${Number(file.id)}&select=id`, { method: 'PATCH', body: { nom } });
    file.nom = nom;
  }
  async function deleteCompta() {
    ownerOnly();
    await db(`comptas?id=eq.${Number(file.id)}`, { method: 'DELETE' });
    localStorage.removeItem(CURRENT_KEY);
    file = null; data = null;
  }
  async function listShares() {
    ownerOnly();
    return db(`partages?compta_id=eq.${Number(file.id)}&select=email,role&order=email`);
  }
  async function addShare(email, role) {
    ownerOnly();
    email = String(email || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw err('Adresse email invalide.');
    if (email === getSession().email.toLowerCase()) throw err('C\'est votre propre adresse : vous avez déjà accès.');
    if (!['editeur', 'lecteur'].includes(role)) throw err('Rôle invalide.');
    await db('partages?on_conflict=compta_id,email&select=email', {
      method: 'POST', prefer: 'resolution=merge-duplicates', body: { compta_id: Number(file.id), email, role },
    });
  }
  async function removeShare(email) {
    ownerOnly();
    await db(`partages?compta_id=eq.${Number(file.id)}&email=eq.${encodeURIComponent(email)}`, { method: 'DELETE' });
  }
  function leaveCompta() {
    localStorage.removeItem(CURRENT_KEY);
    file = null; data = null;
  }

  // ---------- démarrage et connexion ----------
  // Lien reçu par email (confirmation d'inscription, invitation ou mot de passe oublié) : il ouvre
  // le site avec un jeton dans l'adresse ; on garde la session (et on fait choisir un mot de passe
  // si besoin).
  let mustSetPassword = false;
  let linkType = '';
  function readLinkFromEmail() {
    const h = new URLSearchParams(location.hash.slice(1));
    if (!h.get('access_token') && !h.get('error_description')) return;
    history.replaceState(null, '', location.pathname + location.search);
    if (h.get('error_description')) {
      throw err('Ce lien est invalide ou a expiré (' + h.get('error_description').replace(/\+/g, ' ')
        + '). Demandez un nouveau lien.', 'LINK');
    }
    setSession({ access_token: h.get('access_token'), refresh_token: h.get('refresh_token'), expires_in: h.get('expires_in') });
    linkType = h.get('type') || '';
    mustSetPassword = ['invite', 'recovery'].includes(linkType);
  }

  // ouvre la dernière compta utilisée, sinon fait choisir ; renvoie l'étape à afficher
  async function afterLogin() {
    if (mustSetPassword) return 'password';
    const last = localStorage.getItem(CURRENT_KEY);
    if (last) {
      try { return await openCompta(last); } catch (e) {
        if (e.code !== 'NOCOMPTA') throw e;
        localStorage.removeItem(CURRENT_KEY);
      }
    }
    const list = await backend.list();
    if (list.length === 1) return openCompta(list[0].id);
    return 'choose';
  }

  // renvoie l'étape à afficher : 'config' | 'login' | 'password' | 'choose' | 'ready'
  async function init() {
    if (DEMO) return openCompta('demo');
    if (!configured) return 'config';
    readLinkFromEmail();
    if (!getSession()) return 'login';
    return afterLogin();
  }
  async function login(email, password) {
    if (!email || !password) throw err('Indiquez votre email et votre mot de passe.');
    try {
      setSession(await auth('token?grant_type=password', { email: email.trim(), password }));
    } catch (e) {
      if (e.status === 400 && /invalid/i.test(e.message)) throw err('Email ou mot de passe incorrect.');
      throw e;
    }
    return afterLogin();
  }
  // création de compte : renvoie 'confirm' si Supabase envoie un email de confirmation
  async function signup(email, password) {
    email = String(email || '').trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw err('Adresse email invalide.');
    if (String(password || '').length < 8) throw err('Le mot de passe doit faire au moins 8 caractères.');
    const back = location.origin + location.pathname;
    const r = await auth(`signup?redirect_to=${encodeURIComponent(back)}`, { email, password });
    if (r && r.access_token) { setSession(r); return afterLogin(); }
    // Supabase répond « comme si » pour un email déjà inscrit (sans identités) : on le signale
    if (r && Array.isArray(r.identities) && r.identities.length === 0) {
      throw err('Un compte existe déjà avec cet email : connectez-vous (ou « Mot de passe oublié ? »).');
    }
    return 'confirm';
  }
  async function setPassword(password) {
    if (String(password || '').length < 8) throw err('Le mot de passe doit faire au moins 8 caractères.');
    await auth('user', { password }, await accessToken());
    mustSetPassword = false;
    return file ? 'ready' : afterLogin();
  }
  async function forgotPassword(email) {
    if (!/\S+@\S+/.test(email || '')) throw err('Indiquez d\'abord votre adresse email.');
    const back = location.origin + location.pathname;
    await auth(`recover?redirect_to=${encodeURIComponent(back)}`, { email: email.trim() });
  }
  function signOut() {
    const s = getSession();
    clearSession();
    localStorage.removeItem(CURRENT_KEY);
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

    if (p === '/api/me') return { readOnly: !file.canEdit, fileName: file.nom, demo: DEMO };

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
      return { asso: r.asso || (DEMO ? '' : file.nom), tresorier: r.tresorier, president: r.president, note: r.notes[year] || '', readOnly: !file.canEdit };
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
    const slug = String(file.nom || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase();
    download(`compta-sauvegarde-${DEMO || !slug ? '' : slug + '-'}${todayIso()}.json`, JSON.stringify(data, null, 1), 'application/json');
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
    init, login, signup, setPassword, forgotPassword, signOut,
    listComptas, openCompta, createCompta, renameCompta, deleteCompta, leaveCompta,
    listShares, addShare, removeShare,
    api, downloadBackup, restore, downloadExport,
    get demo() { return DEMO; },
    get readOnly() { return !!file && !file.canEdit; },
    get isOwner() { return !!file && file.role === 'proprietaire' && !DEMO; },
    get comptaName() { return file ? file.nom : ''; },
    get roleLabel() { return file ? (ROLES[file.role] || file.role) : ''; },
    get userName() { return DEMO ? '' : ((getSession() || {}).email || ''); },
  };
})();
