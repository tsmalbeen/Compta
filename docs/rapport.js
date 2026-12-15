'use strict';
// Compte rendu financier imprimable (assemblée générale)

const $ = (s) => document.querySelector(s);
const MONTHS = ['Janvier', 'Février', 'Mars', 'Avril', 'Mai', 'Juin', 'Juillet', 'Août', 'Septembre', 'Octobre', 'Novembre', 'Décembre'];
const eurFmt = new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR' });
const eur = (c) => eurFmt.format(c / 100);
const signed = (c) => (c > 0 ? '+' : '') + eur(c);
const cls = (c) => (c > 0 ? 'pos' : c < 0 ? 'neg' : '');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtDate = (d) => d.split('-').reverse().join('/');
// comptes de la compta (banque, caisse, livret…), lus avec l'année
let COMPTES = [];
const nomCompte = (id) => (COMPTES.find((c) => c.id === id) || {}).nom || id;
function effect(o, compte) {
  if (o.type === 'transfert') return o.compte === compte ? -o.montant : (o.vers === compte ? o.montant : 0);
  if (o.compte !== compte) return 0;
  return o.type === 'recette' ? o.montant : -o.montant;
}

// données lues via Store (base en ligne) ; sans connexion valide, retour à l'accueil
async function api(path, opts = {}) {
  try {
    return await Store.api(path, opts);
  } catch (e) {
    if (e.code === 'AUTH') { location.href = 'index.html'; }
    throw e;
  }
}

let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), 2000);
}

let year = Number(new URLSearchParams(location.search).get('year')) || new Date().getFullYear();

// ---------- calculs ----------
function totals(ops) {
  const t = { rec: 0, dep: 0, cat: { recette: new Map(), depense: new Map() }, months: Array.from({ length: 12 }, () => ({ rec: 0, dep: 0 })) };
  for (const o of ops) {
    if (o.type === 'transfert') continue;
    const k = o.categorie || 'Sans catégorie';
    t.cat[o.type].set(k, (t.cat[o.type].get(k) || 0) + o.montant);
    const m = t.months[Number(o.date.slice(5, 7)) - 1];
    if (o.type === 'recette') { t.rec += o.montant; m.rec += o.montant; } else { t.dep += o.montant; m.dep += o.montant; }
  }
  t.res = t.rec - t.dep;
  return t;
}
const resultLabel = (r) => (r >= 0 ? 'Excédent' : 'Déficit');

// ---------- rendu ----------
function render(cur, prev, info, years) {
  const N = totals(cur.operations);
  const P = totals(prev.operations);
  const hasPrev = prev.operations.some((o) => o.type !== 'transfert');
  const y1 = year - 1;

  // sélecteur d'année
  const ys = new Set(years); ys.add(year);
  $('#yearSelect').innerHTML = [...ys].sort().map((y) => `<option ${y === year ? 'selected' : ''}>${y}</option>`).join('');
  $('#backBtn').href = 'index.html';
  document.title = `Compte rendu financier ${year}`;

  // en-tête et champs modifiables
  $('#period').textContent = `Exercice du 1er janvier au 31 décembre ${year}`;
  for (const el of document.querySelectorAll('[data-field]')) el.textContent = info[el.dataset.field] || '';
  syncNoteVisibility();

  // trésorerie
  COMPTES = cur.comptes;
  const ids = COMPTES.map((c) => c.id);
  const start = {}, end = {};
  for (const c of ids) {
    start[c] = cur.report[c].all;
    end[c] = start[c] + cur.operations.reduce((s, o) => s + effect(o, c), 0);
  }

  // statut : provisoire ou clôturé
  $('#status').innerHTML = cur.locked
    ? `Comptes de l'exercice arrêtés : exercice clôturé le ${fmtDate(cur.locked.date)}`
    : '<b>Document provisoire</b> : exercice non clôturé, les montants peuvent encore évoluer';
  $('#status').className = 'status ' + (cur.locked ? 'ok' : 'draft');
  const sumIds = (o) => ids.reduce((t, c) => t + o[c], 0);
  const startTotal = sumIds(start), endTotal = sumIds(end);

  // 1. synthèse
  const box = (lbl, val, prevVal, extra = '', sw = '') => `
    <div class="box ${extra}">
      <div class="lbl">${sw}${lbl}</div>
      <div class="val ${extra.includes('result') ? cls(val) : ''}">${eur(val)}</div>
      ${hasPrev ? `<div class="prev">${y1} : ${eur(prevVal)}</div>` : ''}
    </div>`;
  $('#summary').innerHTML =
    box(`Recettes ${year}`, N.rec, P.rec, '', '<i class="sw rec"></i>') +
    box(`Dépenses ${year}`, N.dep, P.dep, '', '<i class="sw dep"></i>') +
    box(`${resultLabel(N.res)} ${year}`, N.res, P.res, 'result');
  let txt = `L'exercice ${year} se solde par ${N.res >= 0 ? 'un excédent' : 'un déficit'} de <b>${eur(Math.abs(N.res))}</b>, `
    + `pour ${eur(N.rec)} de recettes et ${eur(N.dep)} de dépenses.`;
  if (hasPrev) txt += ` L'exercice ${y1} présentait ${P.res >= 0 ? 'un excédent' : 'un déficit'} de ${eur(Math.abs(P.res))}.`;
  txt += ` Au 31 décembre ${year}, la trésorerie s'élève à <b>${eur(endTotal)}</b>`
    + (ids.length > 1 ? ` (${COMPTES.map((c) => `${esc(c.nom)} : ${eur(end[c.id])}`).join(', ')}).` : '.');
  $('#summaryText').innerHTML = txt;

  // 2. compte de résultat
  catTable('#tDep', N.cat.depense, P.cat.depense, N.dep, P.dep, 'dep', hasPrev);
  catTable('#tRec', N.cat.recette, P.cat.recette, N.rec, P.rec, 'rec', hasPrev);
  const prevCol = (v) => (hasPrev ? `<td>${v}</td>` : '');
  $('#tRes').innerHTML = `
    <thead><tr><th></th><th>${year}</th>${hasPrev ? `<th>${y1}</th>` : ''}</tr></thead>
    <tbody>
      <tr><td>Total des recettes</td><td>${eur(N.rec)}</td>${prevCol(eur(P.rec))}</tr>
      <tr><td>Total des dépenses</td><td>${eur(N.dep)}</td>${prevCol(eur(P.dep))}</tr>
      <tr class="total big"><td>${resultLabel(N.res)} de l'exercice</td><td class="${cls(N.res)}">${signed(N.res)}</td>
        ${prevCol(`<span class="${cls(P.res)}">${signed(P.res)}</span>`)}</tr>
    </tbody>`;

  // 3. trésorerie
  const isOpening = cur.opening && cur.opening.year === year;
  $('#tTreso').innerHTML = `
    <thead><tr><th>Compte</th><th>${isOpening ? 'Solde de départ' : 'Solde'} au 01/01/${year}</th><th>Solde au 31/12/${year}</th><th>Variation</th></tr></thead>
    <tbody>
      ${COMPTES.map(({ id, nom }) => `<tr><td>${esc(nom)}</td><td>${eur(start[id])}</td><td>${eur(end[id])}</td>
        <td class="${cls(end[id] - start[id])}">${signed(end[id] - start[id])}</td></tr>`).join('')}
      <tr class="total"><td>Total trésorerie</td><td>${eur(startTotal)}</td><td>${eur(endTotal)}</td>
        <td class="${cls(endTotal - startTotal)}">${signed(endTotal - startTotal)}</td></tr>
    </tbody>`;

  const notes = [];
  if (endTotal - startTotal === N.res) {
    notes.push(`La variation de la trésorerie (${signed(endTotal - startTotal)}) correspond au résultat de l'exercice.`);
  }
  // transferts entre comptes, regroupés par sens (« Banque → Caisse : 300 € »)
  const flux = new Map();
  for (const o of cur.operations.filter((x) => x.type === 'transfert')) {
    const k = `${nomCompte(o.compte)} → ${nomCompte(o.vers)}`;
    flux.set(k, (flux.get(k) || 0) + o.montant);
  }
  if (flux.size) {
    notes.push(`Transferts entre comptes (sans effet sur le résultat) : ${[...flux].map(([k, v]) => `${esc(k)} ${eur(v)}`).join(' ; ')}.`);
  }
  // Rapprochement bancaire : chèques émis/reçus avant le 31/12 mais pas encore passés en banque à cette date
  const pending = cur.pendingAtEnd;
  let pendingHtml = '';
  if (pending.length) {
    // solde attendu sur le relevé de chaque compte concerné par des chèques en attente
    const releves = COMPTES.filter((c) => pending.some((o) => effect(o, c.id) !== 0))
      .map((c) => `${esc(c.nom)} : ${eur(end[c.id] - pending.reduce((s, o) => s + effect(o, c.id), 0))}`);
    const pl = pending.length > 1;
    notes.push(`${pending.length} chèque${pl ? 's' : ''} non encaissé${pl ? 's' : ''} au 31/12/${year} `
      + `${pl ? 'sont inclus' : 'est inclus'} dans les soldes ci-dessus. Les relevés au 31/12/${year} `
      + `devraient donc indiquer : ${releves.join(', ')} (rapprochement bancaire).`);
    pendingHtml = `<h3>Chèques non encaissés au 31/12/${year}</h3>
      <table class="fin compact keep"><thead><tr><th>N°</th><th class="l">Date</th><th class="l">Libellé</th><th class="l">Encaissé le</th><th>Recette</th><th>Dépense</th></tr></thead><tbody>
      ${pending.map((o) => `<tr><td>${o.id}</td><td class="l">${fmtDate(o.date)}</td><td class="l">${esc(o.libelle) || '—'}</td>
        <td class="l">${o.encaisse && o.date_encaissement ? fmtDate(o.date_encaissement) : '<span class="muted">pas encore</span>'}</td>
        <td>${o.type === 'recette' ? eur(o.montant) : ''}</td><td>${o.type === 'depense' ? eur(o.montant) : ''}</td></tr>`).join('')}
      </tbody></table>`;
  }
  $('#tresoNotes').innerHTML = (notes.length ? `<ul class="notes">${notes.map((n) => `<li>${n}</li>`).join('')}</ul>` : '') + pendingHtml;

  // 4. mois par mois
  $('#tMonths').innerHTML = `
    <thead><tr><th>Mois</th><th>Recettes</th><th>Dépenses</th><th>Résultat</th></tr></thead>
    <tbody>${N.months.map((m, i) => `<tr><td>${MONTHS[i]}</td>
      <td>${m.rec ? eur(m.rec) : '—'}</td><td>${m.dep ? eur(m.dep) : '—'}</td>
      <td class="${cls(m.rec - m.dep)}">${m.rec || m.dep ? signed(m.rec - m.dep) : '—'}</td></tr>`).join('')}</tbody>
    <tfoot><tr><td>Total</td><td>${eur(N.rec)}</td><td>${eur(N.dep)}</td><td class="${cls(N.res)}">${signed(N.res)}</td></tr></tfoot>`;

  // signatures
  const today = new Date().toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });
  $('#madeOn').textContent = `Fait le ${today}.`;

  // annexe
  const ops = [...cur.operations].sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);
  $('#tDetail').innerHTML = `
    <thead><tr><th>N°</th><th>Date</th><th class="l">Libellé</th><th class="l">Catégorie</th><th class="l">Compte</th><th>Recette</th><th>Dépense</th></tr></thead>
    <tbody>${ops.map((o) => o.type === 'transfert'
      ? `<tr class="muted"><td>${o.id}</td><td>${fmtDate(o.date)}</td><td class="l">${esc(o.libelle) || 'Transfert'}</td><td class="l">Transfert</td>
           <td class="l">${esc(nomCompte(o.compte))} → ${esc(nomCompte(o.vers))}</td><td colspan="2" style="text-align:center">${eur(o.montant)}</td></tr>`
      : `<tr><td>${o.id}</td><td>${fmtDate(o.date)}</td><td class="l">${esc(o.libelle) || '—'}${o.encaisse ? '' : ' <span class="muted">(chèque non encaissé)</span>'}</td>
           <td class="l">${esc(o.categorie)}</td><td class="l">${esc(nomCompte(o.compte))}</td>
           <td>${o.type === 'recette' ? eur(o.montant) : ''}</td><td>${o.type === 'depense' ? eur(o.montant) : ''}</td></tr>`).join('')
      || '<tr><td colspan="7" class="l muted">Aucune opération.</td></tr>'}</tbody>
    <tfoot><tr><td colspan="5">Total (${ops.length} opération${ops.length > 1 ? 's' : ''})</td><td>${eur(N.rec)}</td><td>${eur(N.dep)}</td></tr></tfoot>`;
}

// Tableau d'une colonne du compte de résultat (dépenses ou recettes par catégorie)
function catTable(sel, cur, prev, total, prevTotal, color, hasPrev) {
  const names = [...new Set([...cur.keys(), ...(hasPrev ? prev.keys() : [])])]
    .sort((a, b) => (cur.get(b) || 0) - (cur.get(a) || 0) || (prev.get(b) || 0) - (prev.get(a) || 0));
  const max = Math.max(1, ...cur.values());
  const head = `<thead><tr><th>Catégorie</th><th>${year}</th><th class="pct">Part</th>${hasPrev ? `<th>${year - 1}</th>` : ''}</tr></thead>`;
  const rows = names.map((n) => {
    const v = cur.get(n) || 0;
    const pct = total ? Math.round((v / total) * 100) : 0;
    return `<tr><td>${esc(n)}</td><td>${v ? eur(v) : '—'}</td>
      <td class="pct"><i class="bar" style="width:${(v / max) * 60}px;background:var(--${color})"></i>${pct} %</td>
      ${hasPrev ? `<td>${prev.get(n) ? eur(prev.get(n)) : '—'}</td>` : ''}</tr>`;
  }).join('') || `<tr><td colspan="${hasPrev ? 4 : 3}" class="muted">Aucune.</td></tr>`;
  $(sel).innerHTML = head + `<tbody>${rows}</tbody>
    <tfoot><tr><td>Total</td><td>${eur(total)}</td><td class="pct">100 %</td>${hasPrev ? `<td>${eur(prevTotal)}</td>` : ''}</tr></tfoot>`;
}

// ---------- zones modifiables ----------
function syncNoteVisibility() {
  // une section « Commentaires » vide n'est pas imprimée
  $('#noteSection').classList.toggle('print-hide', !$('[data-field=note]').textContent.trim());
}
for (const el of document.querySelectorAll('[data-field]')) {
  let saved = null;
  el.addEventListener('focus', () => { saved = el.innerText.trim(); });
  el.addEventListener('blur', async () => {
    const value = el.innerText.trim();
    if (!value) el.textContent = ''; // pour réafficher l'indication
    syncNoteVisibility();
    if (value === saved) return;
    try {
      await api('/api/report-info', { method: 'POST', body: { year, field: el.dataset.field, value } });
      toast('Enregistré');
    } catch (e) { toast(e.message); }
  });
  // champs d'une ligne : Entrée valide
  if (el.dataset.field !== 'note') {
    el.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); el.blur(); } });
  }
  // coller du texte brut uniquement
  el.addEventListener('paste', (e) => {
    e.preventDefault();
    document.execCommand('insertText', false, e.clipboardData.getData('text/plain'));
  });
}

// ---------- barre d'outils ----------
$('#printBtn').addEventListener('click', () => { document.activeElement?.blur(); window.print(); });
$('#yearSelect').addEventListener('change', (e) => {
  year = Number(e.target.value);
  history.replaceState(null, '', `?year=${year}`);
  load();
});
const withDetail = $('#withDetail');
withDetail.checked = localStorage.getItem('rapport-detail') !== '0'; // annexe jointe par défaut
$('#annex').classList.toggle('hidden', !withDetail.checked);
withDetail.addEventListener('change', () => {
  localStorage.setItem('rapport-detail', withDetail.checked ? '1' : '0');
  $('#annex').classList.toggle('hidden', !withDetail.checked);
});

async function load() {
  if ((await Store.init()) !== 'ready') { location.href = 'index.html'; return; }
  // consultation seule : les zones de texte ne sont pas modifiables
  if (Store.readOnly) {
    for (const el of document.querySelectorAll('[data-field]')) el.removeAttribute('contenteditable');
    $('.hint').textContent = 'Consultation seule.';
  }
  const [cur, prev, info, years] = await Promise.all([
    api(`/api/operations?year=${year}`),
    api(`/api/operations?year=${year - 1}`),
    api(`/api/report-info?year=${year}`),
    api('/api/years'),
  ]);
  render(cur, prev, info, years);
}
load();
