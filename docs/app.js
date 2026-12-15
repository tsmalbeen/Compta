'use strict';

// ---------- utilitaires ----------
const $ = (s) => document.querySelector(s);
const MONTHS = ['Janvier', 'Février', 'Mars', 'Avril', 'Mai', 'Juin', 'Juillet', 'Août', 'Septembre', 'Octobre', 'Novembre', 'Décembre'];
const MONTHS_S = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];
const eurFmt = new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR' });
const eur = (cents) => eurFmt.format(cents / 100);
const signed = (cents) => (cents > 0 ? '+' : '') + eur(cents);
const cls = (cents) => (cents > 0 ? 'pos' : cents < 0 ? 'neg' : '');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtDate = (d) => d.split('-').reverse().join('/');
// comptes de la compta ouverte (banque, caisse, livret…) : [{ id, nom }], chargés avec l'année
let COMPTES = [];
const nomCompte = (id) => (COMPTES.find((c) => c.id === id) || {}).nom || id;
const ids = () => COMPTES.map((c) => c.id);
// compte « espèces » : celui dont le nom évoque la caisse ou le liquide
const compteEspeces = () => (COMPTES.find((c) => /caisse|esp[eè]ce|liquide/i.test(c.nom)) || {}).id;
// Effet d'une opération sur un compte (en centimes, signé)
function effect(o, compte) {
  if (o.type === 'transfert') return o.compte === compte ? -o.montant : (o.vers === compte ? o.montant : 0);
  if (o.compte !== compte) return 0;
  return o.type === 'recette' ? o.montant : -o.montant;
}
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

// Toutes les données passent par Store (base en ligne Supabase), qui reproduit l'ancien serveur.
async function api(path, opts = {}) {
  try {
    return await Store.api(path, opts);
  } catch (e) {
    if (e.code === 'AUTH') $('#sessionBanner').classList.remove('hidden');
    throw e;
  }
}

let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), 2500);
}

// ---------- état ----------
const state = { year: new Date().getFullYear(), years: [], report: 0, ops: [], categories: [] };

// ---------- connexion, création de compte, choix de la compta ----------
// step : 'config' | 'login' | 'signup' | 'confirm' | 'password' | 'choose' | 'ready'
function showStep(step, message = '') {
  if (step === 'ready') return startApp();
  $('#app').classList.add('hidden');
  $('#auth').classList.remove('hidden');
  $('#authError').textContent = message;
  const box = $('#authButtons');
  box.innerHTML = '';
  const run = async (fn) => {
    $('#authError').textContent = '';
    box.querySelectorAll('button').forEach((x) => { x.disabled = true; });
    try {
      const next = await fn();
      if (next) return showStep(next);
    } catch (e) {
      $('#authError').textContent = e.message;
    }
    box.querySelectorAll('button').forEach((x) => { x.disabled = false; });
  };
  const lastEmail = localStorage.getItem('compta-last-email') || '';
  const rememberEmail = (v) => localStorage.setItem('compta-last-email', String(v).trim());

  if (step === 'config') {
    $('#authText').innerHTML = `<p>L'application n'est pas encore reliée à sa base de données : il faut compléter le fichier
      <b>config.js</b> (voir le guide GUIDE-EN-LIGNE.md).</p>
      <p>Pour essayer en attendant, ouvrez le <a href="?demo">mode démo</a> (données gardées dans ce navigateur).</p>`;
  } else if (step === 'login') {
    $('#authText').innerHTML = '<p>Connectez-vous pour accéder à vos comptas.</p>';
    box.innerHTML = `<form id="loginForm" class="auth-form">
        <label>Email <input type="email" name="email" autocomplete="username" required></label>
        <label>Mot de passe <input type="password" name="password" autocomplete="current-password" required></label>
        <button class="btn primary" type="submit">Se connecter</button>
        <button class="btn link" type="button" id="forgotBtn">Mot de passe oublié ?</button>
        <hr>
        <button class="btn" type="button" id="toSignup">Créer un compte</button>
      </form>`;
    const f = $('#loginForm');
    f.email.value = lastEmail;
    (f.email.value ? f.password : f.email).focus();
    f.addEventListener('submit', (e) => {
      e.preventDefault();
      rememberEmail(f.email.value);
      run(() => Store.login(f.email.value, f.password.value));
    });
    $('#forgotBtn').addEventListener('click', () => run(async () => {
      await Store.forgotPassword(f.email.value);
      $('#authText').innerHTML = `<p>Si un compte existe pour <b>${esc(f.email.value.trim())}</b>, un email vient de lui être envoyé.
        Ouvrez le lien qu'il contient pour choisir un nouveau mot de passe.</p>`;
    }));
    $('#toSignup').addEventListener('click', () => showStep('signup'));
  } else if (step === 'signup') {
    $('#authText').innerHTML = '<p>Créez votre compte. Vous pourrez ensuite créer votre compta, et la partager si besoin.</p>';
    box.innerHTML = `<form id="signupForm" class="auth-form">
        <label>Email <input type="email" name="email" autocomplete="username" required></label>
        <label>Mot de passe (8 caractères minimum) <input type="password" name="p1" autocomplete="new-password" minlength="8" required></label>
        <label>Confirmer le mot de passe <input type="password" name="p2" autocomplete="new-password" minlength="8" required></label>
        <button class="btn primary" type="submit">Créer mon compte</button>
        <button class="btn link" type="button" id="toLogin">J'ai déjà un compte</button>
      </form>`;
    const f = $('#signupForm');
    f.email.focus();
    f.addEventListener('submit', (e) => {
      e.preventDefault();
      if (f.p1.value !== f.p2.value) { $('#authError').textContent = 'Les deux mots de passe sont différents.'; return; }
      rememberEmail(f.email.value);
      run(() => Store.signup(f.email.value, f.p1.value));
    });
    $('#toLogin').addEventListener('click', () => showStep('login'));
  } else if (step === 'confirm') {
    $('#authText').innerHTML = `<p>✉️ <b>Compte créé.</b> Un email de confirmation vient d'être envoyé à
      <b>${esc(lastEmail)}</b>.</p><p>Ouvrez le lien qu'il contient : il vous ramène ici, connecté.
      Pensez à regarder dans les courriers indésirables.</p>`;
    box.innerHTML = '<button class="btn" type="button" id="toLogin">Retour à la connexion</button>';
    $('#toLogin').addEventListener('click', () => showStep('login'));
  } else if (step === 'password') {
    $('#authText').innerHTML = '<p>Choisissez votre nouveau mot de passe (8 caractères minimum).</p>';
    box.innerHTML = `<form id="pwForm" class="auth-form">
        <label>Nouveau mot de passe <input type="password" name="p1" autocomplete="new-password" minlength="8" required></label>
        <label>Confirmer <input type="password" name="p2" autocomplete="new-password" minlength="8" required></label>
        <button class="btn primary" type="submit">Enregistrer et continuer</button>
      </form>`;
    const f = $('#pwForm');
    f.p1.focus();
    f.addEventListener('submit', (e) => {
      e.preventDefault();
      if (f.p1.value !== f.p2.value) { $('#authError').textContent = 'Les deux mots de passe sont différents.'; return; }
      run(() => Store.setPassword(f.p1.value));
    });
  } else if (step === 'choose') {
    $('#authText').innerHTML = `<p>Connecté : <b>${esc(Store.userName)}</b></p><p>Chargement de vos comptas…</p>`;
    Store.listComptas().then((list) => {
      $('#authText').innerHTML = `<p>Connecté : <b>${esc(Store.userName)}</b></p>` + (list.length
        ? '<p>Choisissez la compta à ouvrir :</p>'
        : '<p>Vous n\'avez pas encore de compta. Créez la vôtre (par exemple au nom de l\'association) :</p>');
      box.innerHTML = list.map((c) => `<button class="btn compta-choice" type="button" data-id="${esc(c.id)}">
          <b>${esc(c.nom)}</b><span class="muted">${esc(c.roleLabel)}</span></button>`).join('')
        + `<form id="newForm" class="auth-form ${list.length ? 'hidden' : ''}">
            <label>Nom de la nouvelle compta <input type="text" name="nom" maxlength="100" required placeholder="ex. : Association des …"></label>
            <button class="btn primary" type="submit">Créer la compta</button>
          </form>`
        + (list.length ? '<button class="btn link" type="button" id="showNew">+ Créer une nouvelle compta</button>' : '')
        + '<button class="btn link" type="button" id="chooseLogout">Se déconnecter</button>';
      box.querySelectorAll('.compta-choice').forEach((b) => b.addEventListener('click', () => run(() => Store.openCompta(b.dataset.id))));
      const f = $('#newForm');
      if (!list.length) f.nom.focus();
      f.addEventListener('submit', (e) => { e.preventDefault(); run(() => Store.createCompta(f.nom.value)); });
      const sn = $('#showNew');
      if (sn) sn.addEventListener('click', () => { f.classList.remove('hidden'); sn.remove(); f.nom.focus(); });
      $('#chooseLogout').addEventListener('click', () => { Store.signOut(); location.href = location.pathname; });
    }).catch((e) => {
      $('#authError').textContent = e.message;
      if (e.code === 'AUTH') showStep('login', e.message);
    });
  }
}

// ---------- chargement ----------
async function startApp() {
  $('#auth').classList.add('hidden');
  $('#app').classList.remove('hidden');
  document.body.classList.toggle('readonly', Store.readOnly);
  $('#readonlyBanner').classList.toggle('hidden', !Store.readOnly);
  $('#demoBanner').classList.toggle('hidden', !Store.demo);
  document.body.classList.toggle('owner', Store.isOwner);
  $('#comptaName').textContent = Store.comptaName;
  document.title = `${Store.comptaName} · Ma Compta`;
  $('#fileInfo').innerHTML = Store.demo ? 'Mode démo'
    : `<b>${esc(Store.comptaName)}</b><br>${esc(Store.userName)} · ${esc(Store.roleLabel)}`;
  await loadYears();
  await loadYear(state.year);
}

// retour sur l'onglet : on recharge la compta (saisies faites entre-temps sur un autre appareil)
let lastSync = Date.now();
document.addEventListener('visibilitychange', async () => {
  if (document.visibilityState !== 'visible' || Store.demo || $('#app').classList.contains('hidden')) return;
  if (Date.now() - lastSync < 30000 || document.querySelector('dialog[open]')) return;
  lastSync = Date.now();
  try { await Store.refresh(); await loadYears(); await loadYear(state.year); } catch { /* hors ligne : on garde l'affichage */ }
});

// le fichier a été rechargé (modifié depuis un autre appareil) : on réaffiche
window.addEventListener('compta:reloaded', () => { loadYears().then(() => loadYear(state.year)); });

$('#reconnectBtn').addEventListener('click', () => {
  Store.signOut();
  location.reload();
});

async function loadYears() {
  state.years = await api('/api/years');
  if (!state.years.includes(state.year)) state.years.push(state.year);
  state.years.sort();
}

async function loadYear(year) {
  state.year = year;
  const [data, cats] = await Promise.all([api(`/api/operations?year=${year}`), api('/api/categories')]);
  COMPTES = data.comptes;
  state.report = data.report; // { idCompte: {all, cleared} } au 1er janvier
  state.reportTotal = ids().reduce((t, c) => t + data.report[c].all, 0);
  state.opening = data.opening;
  state.locked = data.locked; // date de clôture ou null
  state.ops = data.operations;
  state.categories = cats;
  render();
}

// ---------- calculs ----------
function computeMonths() {
  const months = Array.from({ length: 12 }, () => ({ rec: 0, dep: 0, n: 0 }));
  for (const o of state.ops) {
    const m = months[Number(o.date.slice(5, 7)) - 1];
    m.n++;
    if (o.type === 'transfert') continue; // un transfert n'est ni une recette ni une dépense
    m[o.type === 'recette' ? 'rec' : 'dep'] += o.montant;
  }
  let cumul = state.reportTotal;
  for (const m of months) { m.res = m.rec - m.dep; cumul += m.res; m.cumul = cumul; }
  return months;
}

function byCategory(type) {
  const map = new Map();
  for (const o of state.ops) {
    if (o.type !== type) continue;
    const k = o.categorie || 'Sans catégorie';
    map.set(k, (map.get(k) || 0) + o.montant);
  }
  return [...map.entries()].sort((a, b) => b[1] - a[1]);
}

// ---------- rendu ----------
function render() {
  renderYearSelect();
  const months = computeMonths();
  renderKpis(months);
  renderChart(months);
  renderMonthTable(months);
  renderCats('#catDep', 'depense', 'dep');
  renderCats('#catRec', 'recette', 'rec');
  renderFilters();
  renderOps();
  $('#catList').innerHTML = [...new Set(state.categories.map((c) => c.categorie))]
    .map((c) => `<option value="${esc(c)}">`).join('');
}

// Bandeau et menu de clôture de l'exercice
function renderLock() {
  const b = $('#lockBanner');
  const L = state.locked; // { year, date } : clôture qui s'applique à cette année
  b.classList.toggle('hidden', !L);
  if (L) {
    const why = L.year === state.year
      ? `Exercice ${state.year} clôturé le ${fmtDate(L.date)}.`
      : `Exercice ${state.year} verrouillé : l'exercice ${L.year}, qui le suit, a été clôturé le ${fmtDate(L.date)}.`;
    b.innerHTML = `🔒 <span><b>${why}</b>
      Les opérations ne peuvent plus être modifiées. Seul l'encaissement des chèques reste possible.</span>
      <span class="spacer"></span><button class="btn small write-only" id="unlockBtn">Rouvrir l'exercice ${L.year}</button>`;
    $('#unlockBtn').addEventListener('click', () => toggleLock(false, L.year));
  }
  $('#lockLink').textContent = L ? `Rouvrir l'exercice ${L.year}` : `Clôturer l'exercice ${state.year}…`;
}

async function toggleLock(lock, year = state.year) {
  const msg = lock
    ? `Clôturer l'exercice ${year} ?\n\nÀ faire une fois les comptes approuvés par l'assemblée générale. `
      + `Les opérations de ${year} et des années précédentes ne pourront plus être ajoutées, modifiées ni supprimées. `
      + 'Vous pourrez rouvrir l\'exercice si une correction est vraiment nécessaire.'
    : `Rouvrir l'exercice ${year} ?\n\nÀ ne faire que pour corriger une erreur, car les comptes ont pu être approuvés en l'état par l'AG.`;
  if (!confirm(msg)) return;
  try {
    await api('/api/lock', { method: 'POST', body: { year, locked: lock } });
    toast(lock ? 'Exercice clôturé' : 'Exercice rouvert');
    await loadYear(state.year);
  } catch (err) { toast(err.message); }
}

function renderYearSelect() {
  renderLock();
  $('#reportBtn').href = `rapport.html?year=${state.year}`;
  $('#yearSelect').innerHTML = state.years.map((y) => `<option ${y === state.year ? 'selected' : ''}>${y}</option>`).join('');
}

function renderKpis(months) {
  const rec = months.reduce((s, m) => s + m.rec, 0);
  const dep = months.reduce((s, m) => s + m.dep, 0);
  const res = rec - dep;
  const now = new Date();
  // nombre de mois écoulés (pour la moyenne) : 12 pour une année passée
  const elapsed = state.year < now.getFullYear() ? 12 : state.year > now.getFullYear() ? 12 : now.getMonth() + 1;
  const tauxEpargne = rec > 0 ? Math.round((res / rec) * 100) : null;
  const k = (lbl, val, sub, extra = '', sw = '') =>
    `<div class="kpi"><div class="lbl">${sw}${lbl}</div><div class="val ${extra}">${val}</div><div class="sub">${sub}</div></div>`;
  $('#kpis').innerHTML = [
    k('Recettes ' + state.year, eur(rec), ((n) => `${n} opération${n > 1 ? 's' : ''}`)(state.ops.filter((o) => o.type === 'recette').length), '', '<i class="sw sw-rec"></i>'),
    k('Dépenses ' + state.year, eur(dep), `moyenne ${eur(Math.round(dep / elapsed))} / mois`, '', '<i class="sw sw-dep"></i>'),
    k('Résultat de l\'année', signed(res), tauxEpargne === null ? 'recettes − dépenses' : `soit ${tauxEpargne} % des recettes épargnés`, cls(res)),
  ].join('');
  renderAccounts();
}

// Soldes au 31/12 par compte : « all » = tous chèques, « cleared » = chèques encaissés seulement
function renderAccounts() {
  const k = (lbl, val, sub, cardCls = '') =>
    `<div class="kpi ${cardCls}"><div class="lbl">${lbl}</div><div class="val ${cls(val)}">${eur(val)}</div><div class="sub">${sub}</div></div>`;
  if (!COMPTES.length) {
    $('#accounts').innerHTML = `<div class="kpi total no-account"><div class="lbl">Aucun compte</div>
      <div class="sub">Créez les comptes de l'association (par exemple Banque, Caisse, Livret A) pour commencer à saisir des opérations.</div>
      <div><button class="btn primary write-only" type="button" id="firstAccount">+ Créer un compte</button></div></div>`;
    const fb = $('#firstAccount');
    if (fb) fb.addEventListener('click', openComptes);
    return;
  }
  const end = {};
  for (const c of ids()) {
    end[c] = {
      all: state.report[c].all + state.ops.reduce((s, o) => s + effect(o, c), 0),
      cleared: state.report[c].cleared + state.ops.filter((o) => o.encaisse).reduce((s, o) => s + effect(o, c), 0),
    };
  }
  const totalAll = ids().reduce((t, c) => t + end[c].all, 0);
  const totalCleared = ids().reduce((t, c) => t + end[c].cleared, 0);
  const pending = state.ops.filter((o) => !o.encaisse).length;
  const startLbl = state.opening && state.opening.year === state.year ? 'solde de départ au 1/01' : 'au 1/01';
  const cards = COMPTES.map((c) => {
    const gap = end[c.id].all - end[c.id].cleared;
    const p = state.ops.filter((o) => !o.encaisse && effect(o, c.id) !== 0).length;
    return gap || p
      ? k(`${esc(c.nom)} <span class="muted">(chèques encaissés)</span>`, end[c.id].cleared,
        `avec tous les chèques : ${eur(end[c.id].all)}<br>${p} chèque${p > 1 ? 's' : ''} en attente · écart ${signed(gap)}`)
      : k(esc(c.nom), end[c.id].all, `${startLbl} : ${eur(state.report[c.id].all)}`);
  });
  const manage = '<a href="#" class="comptes-edit write-only">gérer les comptes</a>';
  const openingLink = `<a href="#" class="opening-edit write-only">${state.opening ? 'modifier le départ' : 'définir un solde de départ'}</a>`;
  $('#accounts').innerHTML = [
    ...cards,
    k('Total réel <span class="muted">(chèques encaissés)</span>', totalCleared,
      `tous les comptes, sans les chèques en attente${pending ? ` (${pending})` : ''} · ${manage}`, 'total'),
    k('Total prévu <span class="muted">(tous chèques)</span>', totalAll,
      `${startLbl} : ${eur(state.reportTotal)} · ${openingLink}`, 'total'),
  ].join('');
  $('#accounts .opening-edit').addEventListener('click', (e) => { e.preventDefault(); openOpening(); });
  $('#accounts .comptes-edit').addEventListener('click', (e) => { e.preventDefault(); openComptes(); });
}

function renderChart(months) {
  const W = 640, H = 260, L = 64, R = 8, T = 10, B = 26;
  const max = Math.max(1, ...months.map((m) => Math.max(m.rec, m.dep)));
  // pas "rond" pour l'axe
  const raw = max / 4;
  const pow = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 2, 2.5, 5, 10].map((x) => x * pow).find((x) => x >= raw);
  const top = step * Math.ceil(max / step);
  const y = (v) => T + (H - T - B) * (1 - v / top);
  const slot = (W - L - R) / 12;
  const bw = Math.min(16, (slot - 10) / 2);
  const compact = new Intl.NumberFormat('fr-FR', { notation: 'compact', maximumFractionDigits: 1 });

  let s = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Recettes et dépenses par mois ${state.year}">`;
  for (let v = 0; v <= top + 1e-9; v += step) {
    s += `<line class="${v === 0 ? 'zero' : 'gridline'}" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/>`;
    s += `<text class="axis" x="${L - 8}" y="${y(v) + 4}" text-anchor="end">${compact.format(v / 100)} €</text>`;
  }
  // barre arrondie en haut (4px), posée sur la ligne de base
  const bar = (x, v, c) => {
    if (v <= 0) return '';
    const h = y(0) - y(v), r = Math.min(4, h, bw / 2);
    return `<path class="${c}" d="M${x},${y(0)} V${y(v) + r} Q${x},${y(v)} ${x + r},${y(v)} H${x + bw - r} Q${x + bw},${y(v)} ${x + bw},${y(v) + r} V${y(0)} Z"/>`;
  };
  months.forEach((m, i) => {
    const cx = L + slot * i + slot / 2;
    s += bar(cx - bw - 1, m.rec, 'bar-rec');
    s += bar(cx + 1, m.dep, 'bar-dep');
    s += `<text class="axis" x="${cx}" y="${H - 8}" text-anchor="middle">${MONTHS_S[i]}</text>`;
    s += `<rect class="hit" data-m="${i}" x="${L + slot * i}" y="${T}" width="${slot}" height="${H - T - B}" rx="4"/>`;
  });
  s += '</svg>';
  const el = $('#chart');
  el.innerHTML = s;

  const tip = $('#tooltip');
  el.querySelectorAll('.hit').forEach((r) => {
    r.addEventListener('mousemove', (e) => {
      const i = Number(r.dataset.m), m = months[i];
      tip.innerHTML = `<div class="t-title">${MONTHS[i]} ${state.year}</div>
        <div class="t-row"><span><i class="sw sw-rec"></i>Recettes</span><b>${eur(m.rec)}</b></div>
        <div class="t-row"><span><i class="sw sw-dep"></i>Dépenses</span><b>${eur(m.dep)}</b></div>
        <div class="t-row"><span>Résultat</span><b class="${cls(m.res)}">${signed(m.res)}</b></div>`;
      tip.classList.remove('hidden');
      const x = Math.min(e.clientX + 14, window.innerWidth - tip.offsetWidth - 8);
      tip.style.left = x + 'px';
      tip.style.top = (e.clientY + 14) + 'px';
    });
    r.addEventListener('mouseleave', () => tip.classList.add('hidden'));
    r.addEventListener('click', () => { $('#fMonth').value = r.dataset.m; renderOps(); $('#opsTable').scrollIntoView({ behavior: 'smooth' }); });
  });
}

function renderMonthTable(months) {
  const tot = months.reduce((a, m) => ({ rec: a.rec + m.rec, dep: a.dep + m.dep }), { rec: 0, dep: 0 });
  let h = '<thead><tr><th>Mois</th><th>Recettes</th><th>Dépenses</th><th>Résultat</th><th>Solde cumulé</th></tr></thead><tbody>';
  months.forEach((m, i) => {
    const empty = m.n === 0;
    h += `<tr class="${empty ? 'muted' : ''}"><td>${MONTHS[i]}</td>
      <td>${empty ? '—' : eur(m.rec)}</td><td>${empty ? '—' : eur(m.dep)}</td>
      <td class="${cls(m.res)}">${empty ? '—' : signed(m.res)}</td><td>${eur(m.cumul)}</td></tr>`;
  });
  const res = tot.rec - tot.dep;
  h += `</tbody><tfoot><tr><td>Total ${state.year}</td><td>${eur(tot.rec)}</td><td>${eur(tot.dep)}</td>
    <td class="${cls(res)}">${signed(res)}</td><td>${eur(state.reportTotal + res)}</td></tr></tfoot>`;
  $('#monthTable').innerHTML = h;
}

function renderCats(sel, type, css) {
  const rows = byCategory(type);
  const total = rows.reduce((s, r) => s + r[1], 0);
  const el = $(sel);
  el.className = 'cats ' + css;
  if (!rows.length) { el.innerHTML = '<p class="muted">Rien pour cette année.</p>'; return; }
  const max = rows[0][1];
  el.innerHTML = rows.map(([name, v]) => `
    <div class="cat-row">
      <div class="cat-top"><b>${esc(name)}</b><span>${eur(v)} · ${Math.round((v / total) * 100)} %</span></div>
      <div class="cat-bar"><i style="width:${(v / max) * 100}%"></i></div>
    </div>`).join('');
}

function renderFilters() {
  const keepM = $('#fMonth').value, keepC = $('#fCat').value, keepCp = $('#fCompte').value;
  $('#fCompte').innerHTML = '<option value="">Tous les comptes</option>'
    + COMPTES.map((c) => `<option value="${esc(c.id)}">${esc(c.nom)}</option>`).join('');
  if (ids().includes(keepCp)) $('#fCompte').value = keepCp;
  $('#fMonth').innerHTML = '<option value="">Tous les mois</option>' + MONTHS.map((m, i) => `<option value="${i}">${m}</option>`).join('');
  const cats = [...new Set(state.ops.map((o) => o.categorie).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'fr'));
  $('#fCat').innerHTML = '<option value="">Toutes catégories</option>' + cats.map((c) => `<option>${esc(c)}</option>`).join('');
  $('#fMonth').value = keepM;
  if (cats.includes(keepC)) $('#fCat').value = keepC;
}

function filteredOps() {
  const q = $('#fSearch').value.trim().toLowerCase();
  const t = $('#fType').value, m = $('#fMonth').value, c = $('#fCat').value, cp = $('#fCompte').value;
  return state.ops.filter((o) =>
    (!t || (t === 'attente' ? !o.encaisse : o.type === t)) &&
    (!cp || effect(o, cp) !== 0) && // un transfert concerne les deux comptes
    (m === '' || Number(o.date.slice(5, 7)) - 1 === Number(m)) &&
    (!c || o.categorie === c) &&
    (!q || `${o.libelle} ${o.categorie} ${o.note} ${o.moyen}`.toLowerCase().includes(q)));
}

function renderOps() {
  const ops = filteredOps();
  const tbody = $('#opsTable tbody');
  tbody.innerHTML = ops.map((o) => `
    <tr data-id="${o.id}" class="${o.encaisse ? '' : 'is-pending'}">
      <td class="num">${o.id}</td>
      <td>${fmtDate(o.date)}</td>
      <td class="lib">${esc(o.libelle) || '<span class="muted">—</span>'}${o.note ? `<div class="note">${esc(o.note)}</div>` : ''}</td>
      <td>${o.categorie ? `<span class="tag">${esc(o.categorie)}</span>` : ''}</td>
      <td>${o.type === 'transfert'
        ? `${esc(nomCompte(o.compte))} → ${esc(nomCompte(o.vers))}`
        : `<span class="tag">${esc(nomCompte(o.compte))}</span>`}</td>
      <td class="muted">${o.type === 'transfert' ? 'Transfert' : esc(o.moyen)}</td>
      <td class="c">${o.moyen === 'Chèque'
        ? `<input type="checkbox" data-act="encaisse" ${o.encaisse ? 'checked' : ''} ${Store.readOnly ? 'disabled' : ''} title="${o.encaisse ? 'Encaissé' : 'Pas encore encaissé'}" aria-label="Chèque encaissé">${o.encaisse ? '' : '<span class="pending">en attente</span>'}`
        : ''}</td>
      ${o.type === 'transfert'
        ? `<td class="r transfer" colspan="2">↔ ${eur(o.montant)}</td>`
        : `<td class="r">${o.type === 'recette' ? eur(o.montant) : ''}</td>
           <td class="r">${o.type === 'depense' ? eur(o.montant) : ''}</td>`}
      <td class="actions">
        <button class="btn small write-only" data-act="dup" title="Dupliquer (créer une copie à la date du jour)">Copier</button>
      </td>
    </tr>`).join('');
  const rec = ops.filter((o) => o.type === 'recette').reduce((s, o) => s + o.montant, 0);
  const dep = ops.filter((o) => o.type === 'depense').reduce((s, o) => s + o.montant, 0);
  // avec un filtre de compte : variation du compte (transferts compris) ; sinon recettes − dépenses
  const cp = $('#fCompte').value;
  const net = cp ? ops.reduce((s, o) => s + effect(o, cp), 0) : rec - dep;
  const netLbl = cp ? `variation ${esc(nomCompte(cp))}` : 'solde';
  $('#opsTable tfoot').innerHTML = ops.length
    ? `<tr><td colspan="7">${ops.length} opération${ops.length > 1 ? 's' : ''} · ${netLbl} <span class="${cls(net)}">${signed(net)}</span></td>
       <td class="r">${eur(rec)}</td><td class="r">${eur(dep)}</td><td></td></tr>` : '';
  $('#opsEmpty').classList.toggle('hidden', ops.length > 0);
  $('#opsEmpty').textContent = state.ops.length
    ? 'Aucune opération ne correspond aux filtres.'
    : 'Aucune opération pour cette année. Cliquez sur « + Ajouter une opération » pour commencer.';
}

// ---------- formulaire opération ----------
let editingId = null;
// Adapte le formulaire au type : un transfert n'a ni catégorie, ni moyen de paiement, mais un sens
function syncForm() {
  const f = $('#opForm');
  const transfert = f.type.value === 'transfert';
  $('#compteLbl').textContent = transfert ? 'Du compte' : 'Compte';
  $('#catMoyenRow').classList.toggle('hidden', transfert);
  $('#versWrap').classList.toggle('hidden', !transfert);
  // la case « chèque encaissé » n'apparaît que pour un paiement par chèque
  $('#encaisseWrap').classList.toggle('hidden', transfert || f.moyen.value !== 'Chèque');
  $('#dateEncWrap').classList.toggle('hidden', !f.encaisse.checked);
  if (f.encaisse.checked && !f.date_encaissement.value) f.date_encaissement.value = today();
  f.libelle.placeholder = transfert ? 'ex : Retrait distributeur' : 'ex : Courses Carrefour';
}
$('#opForm').moyen.addEventListener('change', (e) => {
  // espèces → le compte « caisse » ; autre moyen alors que la caisse est choisie → premier autre compte
  const f = e.target.form, esp = compteEspeces();
  if (esp && e.target.value === 'Espèces') f.compte.value = esp;
  else if (esp && e.target.value && f.compte.value === esp) {
    const autre = ids().find((c) => c !== esp);
    if (autre) f.compte.value = autre;
  }
  syncForm();
});
$('#opForm').querySelectorAll('input[name=type]').forEach((r) => r.addEventListener('change', syncForm));
$('#opForm').encaisse.addEventListener('change', syncForm);
function fillCompteSelects() {
  const f = $('#opForm');
  const opts = COMPTES.map((c) => `<option value="${esc(c.id)}">${esc(c.nom)}</option>`).join('');
  f.compte.innerHTML = opts;
  f.vers.innerHTML = opts;
}
function openOp(op = null, duplicate = false) {
  if (!COMPTES.length && !op) {
    if (!Store.readOnly && confirm('Cette compta n\'a encore aucun compte (banque, caisse…).\n\nCréer un compte maintenant ?')) openComptes();
    return;
  }
  const f = $('#opForm');
  f.reset();
  fillCompteSelects();
  // par défaut : premier compte qui n'est pas la caisse, et la caisse (ou le 2e compte) en arrivée
  const esp = compteEspeces();
  f.compte.value = ids().find((c) => c !== esp) || ids()[0];
  f.vers.value = ids().find((c) => c !== f.compte.value) || '';
  $('#opError').textContent = '';
  editingId = op && !duplicate ? op.id : null;
  $('#opTitle').textContent = editingId ? `Opération n° ${editingId}`
    : (duplicate ? 'Copie d\'opération (nouveau numéro)' : 'Nouvelle opération');
  $('#opDelete').classList.toggle('hidden', !editingId);
  const defDate = state.year === new Date().getFullYear() || state.locked ? today() : `${state.year}-01-01`;
  // opération d'un exercice clôturé : consultation seulement
  const readOnly = !!(editingId && state.locked) || Store.readOnly;
  $('#opLocked').textContent = Store.readOnly
    ? 'Consultation seule : vous avez accès au fichier en lecture.'
    : 'Cet exercice est clôturé : l\'opération ne peut plus être modifiée.';
  $('#opLocked').classList.toggle('hidden', !readOnly);
  $('#opSave').classList.toggle('hidden', readOnly);
  if (readOnly) $('#opDelete').classList.add('hidden');
  if (op) {
    f.type.value = op.type;
    f.date.value = duplicate ? defDate : op.date;
    f.montant.value = (op.montant / 100).toFixed(2).replace('.', ',');
    f.libelle.value = op.libelle;
    f.categorie.value = op.categorie;
    f.moyen.value = op.moyen;
    f.compte.value = op.compte;
    if (op.vers) f.vers.value = op.vers;
    f.note.value = op.note;
    // une copie de chèque repart « non encaissé »
    f.encaisse.checked = duplicate ? false : !!op.encaisse;
    f.date_encaissement.value = duplicate ? '' : (op.date_encaissement || '');
  } else {
    f.date.value = defDate;
  }
  syncForm();
  $('#opDialog').showModal();
  f.montant.focus();
  f.montant.select();
}

$('#opForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  const body = {
    type: f.type.value, date: f.date.value,
    montant: f.montant.value.replace(/\s/g, '').replace('€', '').replace(',', '.'),
    libelle: f.libelle.value, categorie: f.categorie.value, moyen: f.moyen.value, note: f.note.value,
    encaisse: f.encaisse.checked,
    date_encaissement: f.encaisse.checked ? f.date_encaissement.value : null,
    compte: f.compte.value,
    vers: f.type.value === 'transfert' ? f.vers.value : null,
  };
  try {
    let num = editingId;
    if (editingId) await api(`/api/operations/${editingId}`, { method: 'PUT', body });
    else num = (await api('/api/operations', { method: 'POST', body })).id;
    $('#opDialog').close();
    if (editingId) toast(`Opération n° ${num} modifiée`);
    else proposeBackup(num);
    const y = Number(body.date.slice(0, 4));
    await loadYears();
    await loadYear(y);
  } catch (err) {
    $('#opError').textContent = err.message;
  }
});

$('#opDelete').addEventListener('click', async () => {
  if (!editingId || !confirm(`Supprimer définitivement l'opération n° ${editingId} ?\n\nSon numéro ne sera pas réutilisé.`)) return;
  await api(`/api/operations/${editingId}`, { method: 'DELETE' });
  $('#opDialog').close();
  toast(`Opération n° ${editingId} supprimée`);
  await loadYear(state.year);
});
$('#opCancel').addEventListener('click', () => $('#opDialog').close());

// clic sur une ligne = modifier, bouton Copier = dupliquer
$('#opsTable tbody').addEventListener('click', (e) => {
  const tr = e.target.closest('tr[data-id]');
  if (!tr) return;
  const op = state.ops.find((o) => o.id === Number(tr.dataset.id));
  if (e.target.dataset.act === 'encaisse') {
    // case cochée = chèque passé en banque
    const checked = e.target.checked;
    api(`/api/operations/${op.id}/encaisse`, { method: 'POST', body: { encaisse: checked } })
      .then(() => { toast(checked ? 'Chèque marqué encaissé' : 'Chèque marqué en attente'); return loadYear(state.year); })
      .catch((err) => { e.target.checked = !checked; toast(err.message); });
    return;
  }
  if (e.target.closest('td.c')) return; // clic à côté de la case : ne rien ouvrir
  openOp(op, e.target.dataset.act === 'dup');
});

// ---------- navigation & menu ----------
$('#addBtn').addEventListener('click', () => openOp());
$('#yearSelect').addEventListener('change', (e) => loadYear(Number(e.target.value)));
$('#prevYear').addEventListener('click', () => {
  const y = state.year - 1;
  if (!state.years.includes(y)) state.years.push(y);
  state.years.sort();
  loadYear(y);
});
$('#nextYear').addEventListener('click', () => {
  const y = state.year + 1;
  if (!state.years.includes(y)) state.years.push(y);
  state.years.sort();
  loadYear(y);
});
['#fSearch', '#fType', '#fMonth', '#fCat', '#fCompte'].forEach((s) => $(s).addEventListener('input', renderOps));

$('#menuBtn').addEventListener('click', (e) => { e.stopPropagation(); $('#menuList').classList.toggle('hidden'); });
document.addEventListener('click', () => $('#menuList').classList.add('hidden'));
$('#exportYear').addEventListener('click', (e) => { e.preventDefault(); Store.downloadExport(state.year); });
$('#exportAll').addEventListener('click', (e) => { e.preventDefault(); Store.downloadExport(null); });
$('#backupLink').addEventListener('click', (e) => { e.preventDefault(); Store.downloadBackup(); });
$('#logout').addEventListener('click', (e) => {
  e.preventDefault();
  Store.signOut();
  location.href = location.pathname; // retire aussi ?demo
});
$('#switchCompta').addEventListener('click', (e) => {
  e.preventDefault();
  if (Store.demo) { alert('En mode démo, il n\'y a qu\'une compta.'); return; }
  Store.leaveCompta();
  showStep('choose');
});
$('#changePassword').addEventListener('click', (e) => {
  e.preventDefault();
  if (Store.demo) { alert('En mode démo, il n\'y a pas de compte.'); return; }
  showStep('password');
});
// ---------- solde de départ ----------
function openOpening() {
  const f = $('#openingForm');
  f.reset();
  $('#openingError').textContent = '';
  f.year.value = state.opening ? state.opening.year : state.year;
  if (!COMPTES.length) { alert('Créez d\'abord les comptes (menu ⋯ › Comptes).'); return; }
  $('#openingSoldes').innerHTML = COMPTES.map((c) => `<label>${esc(c.nom)} (€)
      <input type="text" data-compte="${esc(c.id)}" inputmode="decimal" placeholder="0,00"
        value="${state.opening && state.opening.soldes[c.id] ? (state.opening.soldes[c.id] / 100).toFixed(2).replace('.', ',') : ''}"></label>`).join('');
  $('#openingDelete').classList.toggle('hidden', !state.opening);
  $('#openingDialog').showModal();
  $('#openingSoldes input').focus();
}
// ---------- restauration d'une sauvegarde ----------
$('#restoreLink').addEventListener('click', (e) => { e.preventDefault(); $('#restoreFile').click(); });
$('#restoreFile').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  const ok = confirm(`Importer « ${file.name} » ?\n\n`
    + 'Toutes les données actuelles seront remplacées par celles de ce fichier '
    + '(sauvegarde, ou export de la version installée sur le PC).\n\n'
    + 'Pensez à « Télécharger une sauvegarde » avant si vous voulez pouvoir revenir en arrière '
    + '(Supabase ne garde pas d\'historique avec l\'offre gratuite).');
  if (!ok) return;
  try {
    const r = await Store.restore(await file.text());
    alert(`Données importées : ${r.operations} opération${r.operations > 1 ? 's' : ''}.`);
    await loadYears();
    await loadYear(state.year);
  } catch (err) {
    alert(err.message);
  }
});

$('#lockLink').addEventListener('click', (e) => {
  e.preventDefault();
  if (state.locked) toggleLock(false, state.locked.year); else toggleLock(true);
});
$('#openingLink').addEventListener('click', (e) => { e.preventDefault(); openOpening(); });
$('#openingCancel').addEventListener('click', () => $('#openingDialog').close());
$('#openingForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  try {
    const soldes = {};
    f.querySelectorAll('#openingSoldes input').forEach((i) => { soldes[i.dataset.compte] = i.value; });
    await api('/api/opening', { method: 'POST', body: { year: f.year.value, soldes } });
    $('#openingDialog').close();
    toast('Solde de départ enregistré');
    await loadYears();
    await loadYear(state.year);
  } catch (err) {
    $('#openingError').textContent = err.message;
  }
});
$('#openingDelete').addEventListener('click', async () => {
  if (!confirm('Retirer le solde de départ ?')) return;
  await api('/api/opening', { method: 'POST', body: { remove: true } });
  $('#openingDialog').close();
  toast('Solde de départ retiré');
  await loadYear(state.year);
});

// raccourci : touche « n » pour ajouter
document.addEventListener('keydown', (e) => {
  if (e.key === 'n' && !Store.readOnly && !e.ctrlKey && !e.metaKey && !document.querySelector('dialog[open]') && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) {
    e.preventDefault();
    openOp();
  }
});

// ---------- démarrage ----------
(async () => {
  try {
    showStep(await Store.init());
  } catch (e) {
    // compte sans accès, lien expiré, base injoignable… : retour à l'écran de connexion avec le message
    if (e.code === 'NOCOMPTA') { showStep('choose'); return; }
    if (e.code !== 'LINK' && e.code !== 'AUTH') Store.signOut();
    showStep('login', e.message);
  }
})();

// ---------- paramètres et partage de la compta (propriétaire) ----------
const ROLE_LABEL = { editeur: 'éditeur (peut saisir)', lecteur: 'lecteur (consultation)' };
async function renderShares() {
  const list = $('#shareList');
  list.innerHTML = '<li class="muted">Chargement…</li>';
  try {
    const shares = await Store.listShares();
    list.innerHTML = shares.length ? shares.map((p) => `<li><span>${esc(p.email)}</span>
        <span class="muted">${esc(ROLE_LABEL[p.role] || p.role)}</span>
        <button type="button" class="btn small" data-remove="${esc(p.email)}">Retirer</button></li>`).join('')
      : '<li class="muted">Cette compta n\'est partagée avec personne.</li>';
    list.querySelectorAll('[data-remove]').forEach((b) => b.addEventListener('click', async () => {
      if (!confirm(`Retirer l'accès de ${b.dataset.remove} ?`)) return;
      try { await Store.removeShare(b.dataset.remove); renderShares(); } catch (e) { $('#shareError').textContent = e.message; }
    }));
  } catch (e) { list.innerHTML = ''; $('#shareError').textContent = e.message; }
}
$('#shareLink').addEventListener('click', (e) => {
  e.preventDefault();
  if (!Store.isOwner) return;
  $('#shareError').textContent = '';
  $('#renameForm').nom.value = Store.comptaName;
  $('#shareForm').reset();
  $('#shareDialog').showModal();
  renderShares();
});
$('#shareClose').addEventListener('click', () => $('#shareDialog').close());
$('#renameForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#shareError').textContent = '';
  try {
    await Store.renameCompta(e.target.nom.value);
    $('#comptaName').textContent = Store.comptaName;
    document.title = `${Store.comptaName} · Ma Compta`;
    $('#fileInfo').innerHTML = `<b>${esc(Store.comptaName)}</b><br>${esc(Store.userName)} · ${esc(Store.roleLabel)}`;
    toast('Compta renommée');
  } catch (err) { $('#shareError').textContent = err.message; }
});
$('#shareForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  $('#shareError').textContent = '';
  try {
    await Store.addShare(f.email.value, f.role.value);
    toast('Accès ajouté');
    f.reset();
    renderShares();
  } catch (err) { $('#shareError').textContent = err.message; }
});
$('#deleteCompta').addEventListener('click', async () => {
  const nom = Store.comptaName;
  const typed = prompt(`Supprimer définitivement la compta « ${nom} » et toutes ses opérations ?\n\n`
    + 'Cette action est irréversible. Téléchargez une sauvegarde avant si besoin.\n\n'
    + 'Pour confirmer, tapez le nom de la compta :');
  if (typed === null) return;
  if (typed.trim() !== nom) { alert('Le nom ne correspond pas : rien n\'a été supprimé.'); return; }
  try {
    await Store.deleteCompta();
    $('#shareDialog').close();
    showStep('choose');
  } catch (err) { $('#shareError').textContent = err.message; }
});

// ---------- comptes (banque, caisse, livret…) : créer, renommer, supprimer ----------
async function openComptes() {
  $('#comptesError').textContent = '';
  $('#newCompteForm').reset();
  renderComptes();
  if (!$('#comptesDialog').open) $('#comptesDialog').showModal();
  $('#newCompteForm').nom.focus();
}
function renderComptes() {
  const list = $('#comptesList');
  if (!COMPTES.length) { list.innerHTML = '<li class="muted">Aucun compte pour l\'instant.</li>'; return; }
  list.innerHTML = COMPTES.map((c) => `<li data-id="${esc(c.id)}">
      <input type="text" value="${esc(c.nom)}" maxlength="40" aria-label="Nom du compte">
      <button type="button" class="btn small" data-act="rename">Renommer</button>
      <button type="button" class="btn small danger" data-act="delete">Supprimer</button></li>`).join('');
  list.querySelectorAll('li[data-id]').forEach((li) => {
    const id = li.dataset.id, input = li.querySelector('input');
    const rename = async () => {
      $('#comptesError').textContent = '';
      if (input.value.trim() === nomCompte(id)) return;
      try {
        await api(`/api/comptes/${encodeURIComponent(id)}`, { method: 'PUT', body: { nom: input.value } });
        toast('Compte renommé');
        await loadYear(state.year);
        renderComptes();
      } catch (e) { $('#comptesError').textContent = e.message; }
    };
    li.querySelector('[data-act=rename]').addEventListener('click', rename);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); rename(); } });
    li.querySelector('[data-act=delete]').addEventListener('click', async () => {
      $('#comptesError').textContent = '';
      const nom = nomCompte(id);
      if (!confirm(`Supprimer le compte « ${nom} » ?\n\nC'est possible seulement s'il n'est utilisé par aucune opération (toutes années confondues).`)) return;
      try {
        await api(`/api/comptes/${encodeURIComponent(id)}`, { method: 'DELETE' });
        toast(`Compte « ${nom} » supprimé`);
        await loadYear(state.year);
        renderComptes();
      } catch (e) { $('#comptesError').textContent = e.message; }
    });
  });
}
$('#comptesLink').addEventListener('click', (e) => { e.preventDefault(); openComptes(); });
$('#comptesClose').addEventListener('click', () => $('#comptesDialog').close());
$('#newCompteForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#comptesError').textContent = '';
  try {
    await api('/api/comptes', { method: 'POST', body: { nom: e.target.nom.value } });
    toast(`Compte « ${e.target.nom.value.trim()} » créé`);
    e.target.reset();
    await loadYear(state.year);
    renderComptes();
    e.target.nom.focus();
  } catch (err) { $('#comptesError').textContent = err.message; }
});

// ---------- après chaque ajout : proposer de télécharger une sauvegarde ----------
function proposeBackup(num) {
  $('#saveTitle').textContent = `Opération n° ${num} enregistrée`;
  $('#saveDialog').returnValue = '';
  $('#saveDialog').showModal();
  $('#saveNow').focus();
}
$('#saveDialog').addEventListener('close', () => {
  if ($('#saveDialog').returnValue === 'save') {
    Store.downloadBackup();
    toast('Sauvegarde téléchargée');
  }
});
// clic à côté de la fenêtre = fermer
$('#saveDialog').addEventListener('click', (e) => { if (e.target === $('#saveDialog')) $('#saveDialog').close(); });
