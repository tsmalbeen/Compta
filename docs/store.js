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
      settings: { comptes: [], nextCompte: 1, opening: null, locks: {}, report: { asso: '', tresorier: '', president: '', notes: {} } },
    };
  }
  // anciens comptes fixes (version PC et premières versions en ligne)
  const ANCIENS = { banque: 'Banque', caisse: 'Caisse' };
  const autreAncien = (c) => (c === 'banque' ? 'caisse' : 'banque');

  // Vérifie et complète des données (base en ligne, sauvegarde ou export de la version PC)
  function normalize(d) {
    if (!d || d.app !== 'ma-compta' || !Array.isArray(d.operations)) {
      throw err("Ce fichier n'est pas un fichier de données Ma Compta.");
    }
    const out = emptyData();
    const s = d.settings || {};
    out.operations = d.operations.map((o) => {
      const compte = String(o.compte || (o.moyen === 'Espèces' ? 'caisse' : 'banque'));
      return {
        id: Number(o.id), date: String(o.date), type: o.type, montant: Number(o.montant), compte,
        vers: o.type === 'transfert' ? String(o.vers || autreAncien(compte)) : null,
        libelle: o.libelle || '', categorie: o.categorie || '', moyen: o.moyen || '', note: o.note || '',
        encaisse: o.encaisse === 0 || o.encaisse === false ? 0 : 1,
        date_encaissement: o.date_encaissement || null,
        version: Number(o.version) || 1, created_at: o.created_at || nowIso(), updated_at: o.updated_at || nowIso(),
      };
    });
    for (const o of out.operations) {
      if (!Number.isInteger(o.id) || !isIsoDate(o.date) || !['recette', 'depense', 'transfert'].includes(o.type)
          || !Number.isInteger(o.montant) || !o.compte || (o.type === 'transfert' && (!o.vers || o.vers === o.compte))) {
        throw err(`Opération invalide dans le fichier (n° ${o.id}).`);
      }
    }
    out.nextId = Math.max(Number(d.nextId) || 1, ...out.operations.map((o) => o.id + 1));

    // solde de départ : { year, soldes: { compte: centimes } } (ancien format : { year, banque, caisse })
    let opening = s.opening || null;
    if (opening && !opening.soldes) {
      opening = { year: Number(opening.year), soldes: { banque: Number(opening.banque) || 0, caisse: Number(opening.caisse) || 0 } };
    }
    // comptes : liste libre ; les anciennes données reçoivent Banque et Caisse
    let comptes = Array.isArray(s.comptes) ? s.comptes.map((c) => ({ id: String(c.id), nom: String(c.nom || c.id) })) : null;
    if (!comptes) comptes = out.operations.length || opening ? [{ id: 'banque', nom: 'Banque' }, { id: 'caisse', nom: 'Caisse' }] : [];
    // un compte utilisé mais absent de la liste (fichier modifié à la main) : on le recrée
    const used = new Set(out.operations.flatMap((o) => [o.compte, o.vers]).filter(Boolean));
    if (opening) Object.keys(opening.soldes).forEach((k) => { if (opening.soldes[k]) used.add(k); });
    for (const id of used) if (!comptes.some((c) => c.id === id)) comptes.push({ id, nom: ANCIENS[id] || id });
    if (opening) opening.soldes = Object.fromEntries(comptes.map((c) => [c.id, Number(opening.soldes[c.id]) || 0]));

    out.settings.comptes = comptes;
    out.settings.nextCompte = Math.max(Number(s.nextCompte) || 1,
      ...comptes.map((c) => Number((/^c(\d+)$/.exec(c.id) || [])[1] || 0) + 1));
    out.settings.opening = opening;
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
  // En base, une compta = une ligne de « comptas » (nom, réglages : solde de départ, clôtures,
  // textes du compte rendu) + une ligne de « operations » par opération. Le numéro (id) de chaque
  // opération est attribué par la base. Chaque ligne a une « version » : une écriture n'a lieu que
  // si personne ne l'a modifiée entre-temps (sinon : rechargement et message).
  const ROLES = { proprietaire: 'propriétaire', editeur: 'éditeur', lecteur: 'lecteur' };
  const OP_FIELDS = ['date', 'type', 'montant', 'compte', 'vers', 'libelle', 'categorie', 'moyen', 'note', 'encaisse', 'date_encaissement'];
  const toRow = (op) => {
    const r = {};
    for (const k of OP_FIELDS) if (k in op) r[k] = k === 'encaisse' ? !!op.encaisse : op[k];
    return r;
  };
  const fromRow = (r) => ({
    id: Number(r.id), date: String(r.date).slice(0, 10), type: r.type, montant: Number(r.montant), compte: r.compte,
    vers: r.vers || null,
    libelle: r.libelle || '', categorie: r.categorie || '', moyen: r.moyen || '', note: r.note || '',
    encaisse: r.encaisse === false || r.encaisse === 0 ? 0 : 1,
    date_encaissement: r.date_encaissement ? String(r.date_encaissement).slice(0, 10) : null,
    version: Number(r.version) || 1, created_at: r.created_at || nowIso(), updated_at: r.updated_at || nowIso(),
  });
  const settingsDoc = (settings) => ({ app: 'ma-compta', format: 2, settings });

  // démo : tout est gardé dans ce navigateur, avec les mêmes règles qu'en ligne
  const DEMO_KEY = 'compta-demo-v2';
  const demoDoc = () => {
    const raw = localStorage.getItem(DEMO_KEY);
    if (raw) return JSON.parse(raw);
    return { version: 1, nextId: 1, settings: emptyData().settings, operations: [] };
  };
  const demoSave = (d) => localStorage.setItem(DEMO_KEY, JSON.stringify(d));

  const backend = DEMO ? {
    async list() { return [{ id: 'demo', nom: 'Démo (dans ce navigateur)', role: 'proprietaire' }]; },
    async load() {
      const d = demoDoc();
      return { id: 'demo', nom: 'Démo (dans ce navigateur)', role: 'proprietaire', version: d.version, nextId: d.nextId,
        settings: d.settings, operations: d.operations };
    },
    async saveSettings(settings, version) {
      const d = demoDoc();
      if (d.version !== version) return null;
      d.settings = settings; d.version += 1; demoSave(d);
      return d.version;
    },
    async insertOp(op) {
      const d = demoDoc();
      const row = { ...toRow(op), id: d.nextId++, version: 1, created_at: nowIso(), updated_at: nowIso() };
      d.operations.push(row); demoSave(d);
      return { row, nextId: d.nextId };
    },
    async updateOp(id, fields, version) {
      const d = demoDoc();
      const o = d.operations.find((x) => x.id === id);
      if (!o || o.version !== version) return null;
      Object.assign(o, toRow(fields), { version: version + 1, updated_at: nowIso() }); demoSave(d);
      return o;
    },
    async deleteOp(id, version) {
      const d = demoDoc();
      const i = d.operations.findIndex((x) => x.id === id && x.version === version);
      if (i < 0) return false;
      d.operations.splice(i, 1); demoSave(d);
      return true;
    },
    async importAll(ops, nextId, settings) {
      const d = { version: demoDoc().version + 1, nextId, settings,
        operations: ops.map((o) => ({ ...toRow(o), id: o.id, version: 1, created_at: o.created_at, updated_at: o.updated_at })) };
      demoSave(d);
    },
  } : {
    async list() { return db('rpc/mes_comptas', { method: 'POST', body: {} }); },
    async load(id) {
      const list = await this.list();
      const meta = list.find((c) => String(c.id) === String(id));
      if (!meta) throw err('Cette compta n\'existe plus ou n\'est plus partagée avec vous.', 'NOCOMPTA');
      const cid = Number(meta.id);
      const rows = await db(`comptas?id=eq.${cid}&select=data,version,prochain_numero`);
      if (!rows.length) throw err('Cette compta n\'existe plus ou n\'est plus partagée avec vous.', 'NOCOMPTA');
      // les opérations, par paquets de 1000 (limite de l'API)
      const operations = [];
      for (let offset = 0; ; offset += 1000) {
        const page = await db(`operations?compta_id=eq.${cid}&select=*&order=id&limit=1000&offset=${offset}`);
        operations.push(...page);
        if (page.length < 1000) break;
      }
      const settings = (rows[0].data && rows[0].data.settings) || emptyData().settings;
      return { id: cid, nom: meta.nom, role: meta.role, version: rows[0].version, nextId: rows[0].prochain_numero,
        settings, operations };
    },
    async saveSettings(settings, version) {
      const rows = await db(`comptas?id=eq.${Number(file.id)}&version=eq.${Number(version)}&select=version`, {
        method: 'PATCH',
        body: { data: settingsDoc(settings), version: Number(version) + 1, updated_at: new Date().toISOString(), updated_by: getSession().email },
      });
      return rows.length ? rows[0].version : null;
    },
    async insertOp(op) {
      const rows = await db('operations?select=*', {
        method: 'POST', body: { ...toRow(op), compta_id: Number(file.id), updated_by: getSession().email },
      });
      return { row: rows[0], nextId: rows[0].id + 1 };
    },
    async updateOp(id, fields, version) {
      const rows = await db(`operations?compta_id=eq.${Number(file.id)}&id=eq.${Number(id)}&version=eq.${Number(version)}&select=*`, {
        method: 'PATCH',
        body: { ...toRow(fields), version: Number(version) + 1, updated_at: new Date().toISOString(), updated_by: getSession().email },
      });
      return rows[0] || null;
    },
    async deleteOp(id, version) {
      const rows = await db(`operations?compta_id=eq.${Number(file.id)}&id=eq.${Number(id)}&version=eq.${Number(version)}&select=id`, { method: 'DELETE' });
      return !!(rows && rows.length);
    },
    async importAll(ops, nextId, settings) {
      await db('rpc/importer_operations', { method: 'POST', body: { cid: Number(file.id), ops, prochain: nextId } });
      const cur = await db(`comptas?id=eq.${Number(file.id)}&select=version`);
      await this.saveSettings(settings, cur[0].version);
    },
  };

  // charge une compta en mémoire (réglages + toutes ses opérations)
  async function load(id) {
    const r = await backend.load(id);
    data = normalize({ app: 'ma-compta', operations: r.operations.map(fromRow), settings: r.settings, nextId: r.nextId });
    file = { id: r.id, nom: r.nom, role: r.role, version: r.version, nextId: data.nextId,
      canEdit: r.role === 'proprietaire' || r.role === 'editeur' };
  }
  async function openCompta(id) {
    await load(id);
    if (!DEMO) localStorage.setItem(CURRENT_KEY, String(file.id));
    return 'ready';
  }
  // recharge la compta ouverte (modifications faites depuis un autre appareil)
  async function reloadCompta() {
    if (file) await load(file.id);
  }

  // Les écritures passent l'une après l'autre. Si la base refuse parce que la donnée a changé
  // ailleurs entre-temps, on recharge tout et on prévient au lieu d'écraser.
  let queue = Promise.resolve();
  function serial(fn) {
    const run = async () => {
      if (!file.canEdit) throw err('Vous avez accès à cette compta en lecture seule.');
      return fn();
    };
    const p = queue.then(run, run);
    queue = p.catch(() => {});
    return p;
  }
  async function conflict() {
    await load(file.id);
    window.dispatchEvent(new Event('compta:reloaded'));
    throw err('Les données ont été modifiées depuis un autre appareil. Elles viennent d\'être rechargées : '
      + 'vérifiez puis refaites votre modification.', 'CONFLICT');
  }
  const saveSettings = (settings) => serial(async () => {
    const v = await backend.saveSettings(settings, file.version);
    if (v === null) return conflict();
    file.version = v;
    data.settings = settings;
  });
  const insertOp = (op) => serial(async () => {
    const { row, nextId } = await backend.insertOp(op);
    const o = fromRow(row);
    data.operations.push(o);
    file.nextId = data.nextId = Math.max(data.nextId, nextId);
    return o.id;
  });
  const updateOp = (existing, fields) => serial(async () => {
    const row = await backend.updateOp(existing.id, fields, existing.version);
    if (!row) return conflict();
    const i = data.operations.findIndex((o) => o.id === existing.id);
    data.operations[i] = fromRow(row);
  });
  const deleteOp = (existing) => serial(async () => {
    if (!(await backend.deleteOp(existing.id, existing.version))) return conflict();
    data.operations = data.operations.filter((o) => o.id !== existing.id);
  });

  // ---------- choix, création, partage des comptas ----------
  async function listComptas() {
    return (await backend.list()).map((c) => ({ ...c, roleLabel: ROLES[c.role] || c.role }));
  }
  async function createCompta(nom) {
    nom = String(nom || '').trim();
    if (!nom) throw err('Donnez un nom à la compta (par exemple le nom de l\'association).');
    if (nom.length > 100) throw err('Nom trop long (100 caractères maximum).');
    const rows = await db('comptas?select=id', { method: 'POST', body: { nom, data: settingsDoc(emptyData().settings) } });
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
    if (o.type === 'transfert') return o.compte === compte ? -o.montant : (o.vers === compte ? o.montant : 0);
    if (o.compte !== compte) return 0;
    return o.type === 'recette' ? o.montant : -o.montant;
  }

  function getOpening(d = data) { return d.settings.opening; }
  const comptesIds = (d = data) => d.settings.comptes.map((c) => c.id);
  const nomCompte = (id, d = data) => (d.settings.comptes.find((c) => c.id === id) || {}).nom || id;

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
    const base = withOpening ? opening.soldes : {};
    const before = d.operations.filter((o) => o.date >= from && o.date < `${year}-01-01`);
    const report = {};
    for (const c of comptesIds(d)) {
      report[c] = {
        all: (base[c] || 0) + before.reduce((s, o) => s + effectOn(o, c), 0),
        cleared: (base[c] || 0) + before.filter((o) => o.encaisse).reduce((s, o) => s + effectOn(o, c), 0),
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
    const ids = comptesIds();
    const compte = String(b.compte ?? '');
    const vers = transfert ? String(b.vers ?? '') : null;
    if (!ids.length) errors.push('créez d\'abord un compte (menu ⋯ › Comptes)');
    else if (!ids.includes(compte)) errors.push(transfert ? 'compte de départ invalide' : 'choisissez un compte');
    if (transfert && ids.length) {
      if (!ids.includes(vers)) errors.push('compte d\'arrivée invalide');
      else if (vers === compte) errors.push('les comptes de départ et d\'arrivée doivent être différents');
    }
    const encaisse = moyen !== 'Chèque' ? 1 : (b.encaisse === undefined ? 0 : (b.encaisse ? 1 : 0));
    let dateEnc = null;
    if (moyen === 'Chèque' && encaisse) {
      dateEnc = b.date_encaissement || todayIso();
      if (!isIsoDate(dateEnc)) errors.push("date d'encaissement invalide");
      else if (isIsoDate(b.date) && dateEnc < b.date) errors.push("la date d'encaissement est antérieure à la date du chèque");
    }
    if (errors.length) throw err(errors.join(', '));
    return {
      date: b.date, type: b.type, montant, compte, vers,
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
      return { year: Number(year), comptes: clone(data.settings.comptes), report, opening: clone(getOpening()),
        operations: clone(ops), pendingAtEnd, locked: lockOf(year) };
    }

    if (p === '/api/report-info' && method === 'GET') {
      const year = Number(url.searchParams.get('year')) || new Date().getFullYear();
      const r = data.settings.report;
      return { asso: r.asso || (DEMO ? '' : file.nom), tresorier: r.tresorier, president: r.president, note: r.notes[year] || '', readOnly: !file.canEdit };
    }

    // ---- écritures ----
    // réglages de la compta (textes du compte rendu, clôtures, solde de départ)
    const settings = clone(data.settings);
    const draft = { ...data, settings };

    if (p === '/api/report-info' && method === 'POST') {
      const value = String(b.value ?? '').slice(0, 10000);
      if (['asso', 'tresorier', 'president'].includes(b.field)) settings.report[b.field] = value;
      else if (b.field === 'note' && Number.isInteger(Number(b.year))) settings.report.notes[Number(b.year)] = value;
      else throw err('Champ inconnu');
      await saveSettings(settings);
      return { ok: true };
    }

    if (p === '/api/lock' && method === 'POST') {
      const y = Number(b.year);
      if (!Number.isInteger(y)) throw err('Année invalide');
      const locks = settings.locks;
      if (b.locked) locks[y] = todayIso();
      else {
        const later = Object.keys(locks).map(Number).filter((l) => l > y);
        if (later.length) throw err(`Rouvrez d'abord l'exercice ${Math.max(...later)}`);
        delete locks[y];
      }
      await saveSettings(settings);
      return { ok: true };
    }

    if (p === '/api/opening' && method === 'POST') {
      const cur = getOpening(draft);
      if (b.remove) {
        if (cur && yearLocked(cur.year, draft)) throw err('Le solde de départ concerne un exercice clôturé : rouvrez-le d\'abord');
        settings.opening = null;
        await saveSettings(settings);
        return { ok: true };
      }
      const year = Number(b.year);
      if (!Number.isInteger(year) || year < 1900 || year > 2200) throw err('Année invalide');
      if (yearLocked(Math.min(year, cur ? cur.year : year), draft)) {
        throw err('Le solde de départ concerne un exercice clôturé : rouvrez-le d\'abord');
      }
      const val = { year, soldes: {} };
      const soldes = b.soldes || {};
      for (const c of settings.comptes) {
        const raw = String(soldes[c.id] ?? '').replace(/\s/g, '').replace('€', '').replace(',', '.');
        const cents = raw === '' ? 0 : Math.round(Number(raw) * 100);
        if (!Number.isFinite(cents)) throw err(`Montant invalide pour « ${c.nom} »`);
        val.soldes[c.id] = cents;
      }
      settings.opening = val;
      await saveSettings(settings);
      return { ok: true };
    }

    // comptes : créer, renommer, supprimer (seulement s'il n'est utilisé par aucune opération)
    const nomValide = (nom, exceptId) => {
      nom = String(nom ?? '').trim().replace(/\s+/g, ' ');
      if (!nom) throw err('Donnez un nom au compte (ex. : Banque, Caisse, Livret A).');
      if (nom.length > 40) throw err('Nom trop long (40 caractères maximum).');
      if (settings.comptes.some((c) => c.id !== exceptId && c.nom.toLowerCase() === nom.toLowerCase())) {
        throw err(`Un compte « ${nom} » existe déjà.`);
      }
      return nom;
    };
    if (p === '/api/comptes' && method === 'POST') {
      if (settings.comptes.length >= 20) throw err('20 comptes au maximum.');
      const nom = nomValide(b.nom);
      const id = 'c' + settings.nextCompte++;
      settings.comptes.push({ id, nom });
      if (settings.opening) settings.opening.soldes[id] = 0;
      await saveSettings(settings);
      return { id };
    }
    const mc = p.match(/^\/api\/comptes\/([^/]+)$/);
    if (mc) {
      const id = decodeURIComponent(mc[1]);
      const c = settings.comptes.find((x) => x.id === id);
      if (!c) throw err('Compte introuvable');
      if (method === 'PUT') {
        c.nom = nomValide(b.nom, id);
        await saveSettings(settings);
        return { ok: true };
      }
      if (method === 'DELETE') {
        const n = data.operations.filter((o) => o.compte === id || o.vers === id).length;
        if (n) {
          throw err(`Impossible de supprimer « ${c.nom} » : ${n} opération${n > 1 ? 's l\'utilisent' : ' l\'utilise'}. `
            + 'Modifiez ou supprimez d\'abord ces opérations (filtre « Compte » de la liste), ou renommez le compte.');
        }
        const op = settings.opening;
        if (op && op.soldes[id]) {
          if (yearLocked(op.year, draft)) throw err(`« ${c.nom} » a un solde de départ sur un exercice clôturé : rouvrez-le d'abord.`);
        }
        settings.comptes = settings.comptes.filter((x) => x.id !== id);
        if (op) delete op.soldes[id];
        await saveSettings(settings);
        return { ok: true };
      }
    }

    // opérations : une ligne en base par opération, numéro attribué par la base
    if (p === '/api/operations' && method === 'POST') {
      const op = validateOperation(b);
      if (yearLocked(op.date.slice(0, 4))) throw err(lockedMsg(op.date.slice(0, 4)));
      return { id: await insertOp(op) };
    }

    const m = p.match(/^\/api\/operations\/(\d+)(\/encaisse)?$/);
    if (m) {
      const existing = data.operations.find((o) => o.id === Number(m[1]));
      if (!existing) throw err('Opération introuvable');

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
          if (d && yearLocked(d.slice(0, 4))) throw err(`Cet encaissement tombe dans l'exercice ${d.slice(0, 4)}, qui est clôturé.`);
        }
        await updateOp(existing, { encaisse: b.encaisse ? 1 : 0, date_encaissement: dateEnc });
        return { ok: true };
      }
      if (!m[2] && method === 'PUT') {
        const op = validateOperation(b);
        for (const y of [existing.date.slice(0, 4), op.date.slice(0, 4)]) {
          if (yearLocked(y)) throw err(lockedMsg(y));
        }
        await updateOp(existing, op);
        return { ok: true };
      }
      if (!m[2] && method === 'DELETE') {
        if (yearLocked(existing.date.slice(0, 4))) throw err(lockedMsg(existing.date.slice(0, 4)));
        await deleteOp(existing);
        return { ok: true };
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

  function backupData() {
    return {
      app: 'ma-compta', format: 1, nextId: Math.max(file.nextId || 1, data.nextId || 1),
      operations: data.operations.map(({ version, ...o }) => o), settings: data.settings,
    };
  }
  function downloadBackup() {
    const slug = String(file.nom || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase();
    download(`compta-sauvegarde-${DEMO || !slug ? '' : slug + '-'}${todayIso()}.json`, JSON.stringify(backupData(), null, 1), 'application/json');
  }

  // remplace toutes les données par celles d'un fichier (sauvegarde ou export de la version PC),
  // en gardant les numéros des opérations
  async function restore(text) {
    let parsed;
    try { parsed = JSON.parse(text); } catch { throw err("Ce fichier n'est pas un fichier de données Ma Compta (.json attendu)."); }
    const d = normalize(parsed);
    const ops = d.operations.map(({ version, ...o }) => o);
    await serial(() => backend.importAll(ops, d.nextId, d.settings));
    await load(file.id);
    return { operations: d.operations.length };
  }

  const csvCell = (v) => {
    const s = String(v ?? '');
    return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const MOIS = ['Janvier', 'Février', 'Mars', 'Avril', 'Mai', 'Juin', 'Juillet', 'Août', 'Septembre', 'Octobre', 'Novembre', 'Décembre'];
  const NOM_TYPE = { recette: 'Recette', depense: 'Dépense', transfert: 'Transfert' };
  const money = (c) => (c / 100).toFixed(2).replace('.', ',');
  const frDate = (d) => (d ? d.split('-').reverse().join('/') : '');

  // Export CSV pour Excel : synthèse, catégories, mois par mois (une année), opérations avec soldes
  function buildExport(only) {
    const rows = [];
    const ids = comptesIds();
    const noms = ids.map((c) => nomCompte(c));
    const tot = (o) => ids.reduce((t, c) => t + o[c], 0);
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
      ...noms.map((n) => `${n} au 01/01`), 'Total au 01/01',
      ...noms.map((n) => `${n} au 31/12`), 'Total au 31/12',
      'Chèques non encaissés au 31/12 (nombre)', 'Chèques non encaissés au 31/12 (montant net)',
      'Total au 31/12 sans les chèques non encaissés');
    for (const y of years) {
      const { ops, report, pendingAtEnd } = byYear.get(y);
      const rec = ops.filter((o) => o.type === 'recette').reduce((s, o) => s + o.montant, 0);
      const dep = ops.filter((o) => o.type === 'depense').reduce((s, o) => s + o.montant, 0);
      const start = Object.fromEntries(ids.map((c) => [c, report[c].all]));
      const end = Object.fromEntries(ids.map((c) => [c, report[c].all + sum(ops, c)]));
      const pend = ids.reduce((t, c) => t + sum(pendingAtEnd, c), 0);
      const lock = lockOf(y);
      row(y, lock ? `Clôturé le ${frDate(lock.date)}` : 'Provisoire', money(rec), money(dep), money(rec - dep),
        rec - dep >= 0 ? 'Excédent' : 'Déficit',
        ...ids.map((c) => money(start[c])), money(tot(start)),
        ...ids.map((c) => money(end[c])), money(tot(end)),
        pendingAtEnd.length, money(pend), money(tot(end) - pend));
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
      row('Mois', 'Recettes', 'Dépenses', 'Résultat', ...noms.map((n) => `${n} fin de mois`), 'Total fin de mois');
      const bal = Object.fromEntries(ids.map((c) => [c, report[c].all]));
      MOIS.forEach((mo, i) => {
        const list = ops.filter((o) => Number(o.date.slice(5, 7)) === i + 1);
        const rec = list.filter((o) => o.type === 'recette').reduce((s, o) => s + o.montant, 0);
        const dep = list.filter((o) => o.type === 'depense').reduce((s, o) => s + o.montant, 0);
        for (const c of ids) bal[c] += sum(list, c);
        row(mo, money(rec), money(dep), money(rec - dep), ...ids.map((c) => money(bal[c])), money(tot(bal)));
      });
      row();
    }

    row('OPÉRATIONS');
    row('N° pièce', 'Date', 'Exercice', 'Type', 'Compte', 'Libellé', 'Catégorie', 'Moyen de paiement',
      'Recette', 'Dépense', 'Transfert', ...noms.map((n) => `Solde ${n}`), 'Solde total', 'Chèque encaissé le', 'Note');
    for (const y of years) {
      const { ops, report } = byYear.get(y);
      const bal = Object.fromEntries(ids.map((c) => [c, report[c].all]));
      row('', `01/01/${y}`, y, 'Solde au 1er janvier', '', '', '', '', '', '', '',
        ...ids.map((c) => money(bal[c])), money(tot(bal)), '', '');
      for (const o of ops) {
        for (const c of ids) bal[c] += effectOn(o, c);
        const compte = o.type === 'transfert' ? `${nomCompte(o.compte)} -> ${nomCompte(o.vers)}` : nomCompte(o.compte);
        const enc = o.moyen !== 'Chèque' ? '' : (o.encaisse ? frDate(o.date_encaissement) || 'Oui' : 'Non encaissé');
        row(o.id, frDate(o.date), y, NOM_TYPE[o.type], compte, o.libelle, o.categorie, o.moyen,
          o.type === 'recette' ? money(o.montant) : '', o.type === 'depense' ? money(o.montant) : '',
          o.type === 'transfert' ? money(o.montant) : '',
          ...ids.map((c) => money(bal[c])), money(tot(bal)), enc, o.note);
      }
    }
    return rows.join('\r\n');
  }

  function downloadExport(only) {
    download(`compta-${only || 'tout'}.csv`, '﻿' + buildExport(only), 'text/csv;charset=utf-8');
  }

  return {
    init, login, signup, setPassword, forgotPassword, signOut,
    listComptas, openCompta, createCompta, renameCompta, deleteCompta, leaveCompta, refresh: reloadCompta,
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
