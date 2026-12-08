import * as api from './api.js?v=49';
import { build, enrichWithMgp, enrichDescendantsWithMgp, addDescendants, addAdvisors, addManualAdvisor, removeManualAdvisor, loadPerson, labGraph, findKinship, kinshipLabel, mergeGroup } from './genealogy.js?v=49';
import { layout, bounds, NODE_W, NODE_H } from './layout.js?v=49';

{
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// Comparaison des noms : sans accents, majuscules, tirets ni apostrophes (« Lachièze-Rey » = « lachieze rey »)
const norm = s => (s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

const els = {
  q: $('#q'), form: $('#search'), suggest: $('#suggest'), up: $('#up'), down: $('#down'), wd: $('#wd'),
  opts: $('#opts'), examples: $('#examples'), summary: $('#summary'), stage: $('#stage'), canvas: $('#canvas'),
  svg: $('#svg'), empty: $('#empty'), toolbar: $('#toolbar'), status: $('#status'), panel: $('#panel'),
  listview: $('#listview'), viewPerson: $('#view-person'), viewLab: $('#view-lab'), lab: $('#lab'),
  tabP: $('#tab-person'), tabL: $('#tab-lab'), tabE: $('#tab-etab'), tabK: $('#tab-kin'),
  kinform: $('#kinform'), k1: $('#k1'), k2: $('#k2'), limit: $('#limit'),
  tabG: $('#tab-group'), grpform: $('#grpform'), grpIn: $('#grp-in'),
};

const state = {
  mode: 'person',      // 'person' | 'lab' | 'etab'
  graph: null,
  graphKind: 'person', // 'person' | 'lab'
  selected: null,
  pos: new Map(),
  T: { k: 1, x: 0, y: 0 },
  G: null,
  seq: 0,
  list: false,
  labData: null,
  groupAlts: [],     // homonymes possibles pour les noms d'un groupe
  hist: [],          // états précédents pour annuler une suppression de branche
};

const EXAMPLES = {
  person: ['Cédric Villani', 'Laure Saint-Raymond', 'Emmanuelle Charpentier'],
  lab: ['Observatoire de Paris', 'Laboratoire Temps Espace', "Laboratoire de mathématiques d'Orsay"],
  etab: ['Observatoire de Paris', 'Université Grenoble Alpes', 'École polytechnique'],
  kin: ['Cédric Villani|Laure Saint-Raymond', 'Robin Sultana|Eric Gendron'],
  group: ['Cédric Villani|Laure Saint-Raymond|François Golse|Robin Sultana|Eric Gendron'],
};

// Libellés selon le type d'organisme
const ORG = {
  lab: { one: 'laboratoire', of: 'du laboratoire', in: 'dans le laboratoire', ph: 'Nom ou sigle du laboratoire',
    hp: 'labo', hn: 'labon', intro: "Cherchez un laboratoire par son nom ou son sigle : la page rassemble les thèses qui y ont été préparées et regroupe docteurs et doctorants par lignée de direction.", title: "Toutes les lignées d'un laboratoire" },
  etab: { one: 'établissement', of: "de l'établissement", in: "dans l'établissement", ph: "Université, école, observatoire…",
    hp: 'etab', hn: 'etabn', intro: "Cherchez une université, une école ou un grand établissement : la page rassemble les thèses qui y ont été soutenues et regroupe docteurs et doctorants par lignée de direction.", title: "Toutes les lignées d'un établissement" },
};
const isOrg = () => state.mode !== 'person';
// « de Isaac » → « d'Isaac »
const de = name => (/^[aeiouyhâàéèêîïôöüAEIOUYHÂÀÉÈÊÎÏÔÖÜ]/.test(String(name || '').trim()) ? "d'" : 'de ') + name;

// ---------- couleurs d'épitoge ----------
function discKey(d) {
  const s = norm(d);
  if (!s) return 'autre';
  if (/theolog/.test(s)) return 'theo';
  if (/medec|pharma|sante|odonto|chirurg|veterin|cancer|immuno|epidemio|physiolog|neurosc|pathol|clinique|biologie medic|soins/.test(s)) return 'sante';
  if (/droit|juridi|econom|gestion|finance|science politique|sciences po|management|comptab|marketing/.test(s)) return 'droit';
  if (/lettre|litter|histoire|philo|linguist|langue|sociolog|anthropo|psycho|geograph|art|musi|archeo|education|information et communication|etudes|civilisation|sciences humaines|sciences sociales|ethnolog|demograph|cinema|theatre|patrimoine/.test(s)) return 'let';
  return 'sci';
}
const SOURCE_LABEL = { theses: 'theses.fr', wikidata: 'Wikidata', datacite: 'DataCite', mgp: 'Math. Genealogy', sudoc: 'Sudoc' };
const discColor = (n) => n.source !== 'theses' ? 'var(--d-autre)' : `var(--d-${discKey(n.thesis?.discipline)})`;

// ---------- mesure et coupe des textes ----------
const ctx = document.createElement('canvas').getContext('2d');
function clip(text, max, font) {
  ctx.font = font;
  text = String(text || '');
  if (ctx.measureText(text).width <= max) return text;
  let lo = 0, hi = text.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (ctx.measureText(text.slice(0, mid) + '…').width <= max) lo = mid; else hi = mid - 1;
  }
  return text.slice(0, lo).trimEnd() + '…';
}
const shortEtab = e => (e || '').replace(/\s*\(.*?\)\s*/g, ' ').replace(/^Université\s+(de\s+|d')?/i, 'Univ. ').trim();
const FONT_N = '600 15px Literata, Georgia, serif';
const FONT_M = '12.5px "Instrument Sans", system-ui, sans-serif';

function genLabel(g) {
  if (state.graphKind !== 'person') return '';
  return ({ '-1': 'Directeurs', '-2': 'Grands-directeurs', '-3': 'Arrière-grands-directeurs', 1: 'Doctorants', 2: 'Petits-doctorants', 0: '' })[g]
    ?? (g < 0 ? `${-g}ᵉ génération` : `${g}ᵉ génération ↓`);
}
function genSingular(g) {
  return ({ '-1': 'Directeur·rice de thèse', '-2': 'Grand-parent académique', '-3': 'Arrière-grand-parent académique', 0: 'Personne de départ', 1: 'Doctorant·e', 2: 'Petit·e-doctorant·e' })[g]
    ?? (g < 0 ? `Ancêtre, ${-g}ᵉ génération` : `Descendant·e, ${g}ᵉ génération`);
}
function lifespan(n) {
  if (n.born || n.died) return `${n.born || '?'}–${n.died || ''}`;
  return '';
}
function metaLine(n) {
  if (n.source === 'wikidata') return [lifespan(n), 'Wikidata'].filter(Boolean).join(' · ');
  if (n.source !== 'theses') return [n.thesis?.year, shortEtab(n.thesis?.etab), SOURCE_LABEL[n.source]].filter(Boolean).join(' · ');
  const t = n.thesis;
  if (!t) return n.loaded ? 'Thèse hors theses.fr' : '';
  if (t.external === 'Sudoc') return [t.year, shortEtab(t.etab), 'Sudoc'].filter(Boolean).join(' · ');
  if (t.enCours) return [`En thèse depuis ${t.year || '?'}`, shortEtab(t.etab)].filter(Boolean).join(' · ');
  return [t.year, shortEtab(t.etab)].filter(Boolean).join(' · ');
}

// ---------- grands noms (prix, objets scientifiques à leur nom) et mises en valeur manuelles ----------
const HL_KEY = 'tg-highlight', STARS_KEY = 'tg-stars-v1', UNSTARS_KEY = 'tg-unstars-v1';
const readJSON = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const writeJSON = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* indisponible */ } };
state.hl = readJSON(HL_KEY, false);
state.fame = new Map();        // qid -> { awards, eponyms, examples }
state.fameAsked = new Set();
state.stars = new Set(readJSON(STARS_KEY, []));
state.unstars = new Set(readJSON(UNSTARS_KEY, []));
const starKey = n => (n.wikidata ? 'wd:' + n.wikidata : n.id);
function fameOf(n) { return n.wikidata ? state.fame.get(n.wikidata) : null; }
const inSet = (set, n) => set.has(starKey(n)) || set.has(n.id);
// Mise en valeur effective, sans tenir compte de la case à cocher.
function starOfRaw(n) {
  if (inSet(state.unstars, n)) return null; // grand nom dont l'utilisateur a retiré la mise en valeur
  if (inSet(state.stars, n)) return { manual: true, badge: '★', why: 'Mis en valeur à la main' };
  const f = fameOf(n);
  const known = f && f.sitelinks >= api.FAME_SITELINKS;
  if (!f || (!f.awards.length && !f.eponyms && !known)) return null;
  const why = [f.awards.map(a => a.label + (a.year ? ` (${a.year})` : '')).join(', '),
    f.eponyms ? `${f.eponyms} objet${f.eponyms > 1 ? 's' : ''} scientifique${f.eponyms > 1 ? 's' : ''} à son nom` : '',
    f.sitelinks ? `article Wikipédia en ${f.sitelinks} langues` : ''].filter(Boolean).join(' · ');
  return { manual: false, badge: f.awards[0]?.short || (f.eponyms ? `★ ${f.eponyms}` : '★'), why };
}
function starOf(n) { return state.hl ? starOfRaw(n) : null; }
let fameBusy = false;
async function loadFame() {
  const g = state.graph;
  if (!g || fameBusy) return;
  const nodes = [...g.nodes.values()];
  const missingQ = nodes.filter(n => !n.wikidata && /^\d{8}[\dX]$/i.test(n.id) && !state.fameAsked.has('idref:' + n.id));
  const missingM = nodes.filter(n => !n.wikidata && n.mgp && !state.fameAsked.has('mgp:' + n.mgp));
  const todo = () => [...new Set(nodes.map(n => n.wikidata).filter(q => q && !state.fame.has(q) && !state.fameAsked.has(q)))];
  if (!missingQ.length && !missingM.length && !todo().length) return;
  fameBusy = true;
  try {
    if (missingM.length) {
      // personnes venues du Mathematics Genealogy Project : fiche Wikidata par l'identifiant MGP
      missingM.forEach(n => state.fameAsked.add('mgp:' + n.mgp));
      const m = await api.qidsForMgp(missingM.map(n => n.mgp));
      for (const n of missingM) if (m.has(String(n.mgp))) n.wikidata = m.get(String(n.mgp));
    }
    if (missingQ.length) {
      missingQ.forEach(n => state.fameAsked.add('idref:' + n.id));
      const m = await api.qidsForIdrefs(missingQ.map(n => n.id));
      for (const n of missingQ) if (m.has(n.id)) n.wikidata = m.get(n.id);
    }
    const qs = todo();
    if (qs.length) {
      status(`Recherche des grands noms (${qs.length} personnes)…`, true);
      qs.forEach(q => state.fameAsked.add(q));
      const res = await api.wikidataFame(qs);
      for (const [q, f] of res) state.fame.set(q, f);
      status('');
    }
  } catch { status(''); }
  fameBusy = false;
  if (state.graph === g && state.hl) {
    render(false);
    if (state.selected) renderPanel();
  }
}
function setHighlight(on) {
  state.hl = on;
  writeJSON(HL_KEY, on);
  const box = $('#hl'); if (box) box.checked = on;
  document.querySelectorAll('.hl-legend').forEach(el => { el.hidden = !on; });
  if (state.graph) render(false);
  if (state.selected) renderPanel();
}
// Bascule la mise en valeur d'une personne : retire celle d'un grand nom ou d'un ajout manuel,
// ou l'ajoute (en annulant au besoin un retrait précédent).
function toggleStar(n) {
  const k = starKey(n);
  const drop = set => { set.delete(k); set.delete(n.id); };
  if (state.hl && starOfRaw(n)) {
    drop(state.stars);
    if (starOfRaw(n)) state.unstars.add(k); // c'était un grand nom : on le masque
  } else {
    drop(state.unstars);
    if (!starOfRaw(n)) state.stars.add(k);  // pas un grand nom : mise en valeur manuelle
  }
  writeJSON(STARS_KEY, [...state.stars]);
  writeJSON(UNSTARS_KEY, [...state.unstars]);
  if (!state.hl) setHighlight(true); else { render(false); renderPanel(); }
}

// ---------- statut ----------
let statusTimer;
function status(msg, busy = false, ttl = 0) {
  clearTimeout(statusTimer);
  els.status.innerHTML = msg ? `${busy ? '<span class="spin"></span>' : ''}<span>${esc(msg)}</span>` : '';
  if (ttl) statusTimer = setTimeout(() => status(''), ttl);
}

// ---------- rendu du graphe ----------
function render(fit = false) {
  const g = state.graph;
  if (!g) return;
  if (state.hist.length && state.hist[state.hist.length - 1].graph !== g) { state.hist = []; $('#undo').hidden = true; }
  const nodes = [...g.nodes.values()];
  const edges = [...g.edges.values()].filter(e => g.nodes.has(e.from) && g.nodes.has(e.to));
  // largeur de chaque carte : assez pour le nom complet (impression), un peu plus pour la ligne d'information
  for (const n of nodes) {
    const star = starOf(n);
    ctx.font = FONT_N; const nameW = ctx.measureText(n.name || '?').width;
    ctx.font = FONT_M; const metaW = ctx.measureText(metaLine(n)).width;
    ctx.font = '700 10.5px "Instrument Sans", sans-serif';
    const starW = star ? ctx.measureText(star.badge).width + 20 : 0;
    const docW = n.nbDoctorants ? 60 : 0;
    n.w = Math.ceil(Math.min(900, Math.max(NODE_W, nameW + 33 + 14 + starW, Math.min(metaW + 30 + docW, 320))));
  }
  state.pos = layout(nodes, edges);
  const P = state.pos;
  const H2 = NODE_H / 2, W2 = NODE_W / 2;

  const eSvg = edges.map(e => {
    const a = P.get(e.from), b = P.get(e.to);
    const y1 = a.y + H2, y2 = b.y - H2, my = (y1 + y2) / 2;
    return `<path class="edge ${e.kind}${b.row ? ' back' : ''}" data-f="${esc(e.from)}" data-t="${esc(e.to)}" d="M${a.x},${y1} C${a.x},${my} ${b.x},${my} ${b.x},${y2}"/>`;
  }).join('');

  // étiquettes de génération, à gauche de chaque rangée
  const rows = new Map();
  for (const n of nodes) {
    const p = P.get(n.id), r = rows.get(n.gen);
    rows.set(n.gen, { x: Math.min(r?.x ?? Infinity, p.x - (p.w || NODE_W) / 2), y: Math.min(r?.y ?? Infinity, p.y) });
  }
  const labels = [...rows].map(([gen, r]) => {
    const t = genLabel(gen);
    return t ? `<text class="genlab" x="${r.x - 14}" y="${r.y + 5}" text-anchor="end">${esc(t)}</text>` : '';
  }).join('');

  const nSvg = nodes.map(n => {
    const p = P.get(n.id);
    const NW = n.w || NODE_W, NW2 = NW / 2;
    const star = starOf(n);
    const cls = ['node', n.source !== 'theses' ? 'wikidata' : '', n.id === g.rootId || g.focus?.includes(n.id) ? 'focus' : '', n.id === state.selected ? 'sel' : '', star ? (star.manual ? 'mstar' : 'star') : ''].join(' ');
    const badge = n.nbDoctorants ? `${n.nbDoctorants} doct.` : '';
    const enCours = n.thesis?.enCours;
    const starW = star ? (ctx.font = '700 10.5px "Instrument Sans", sans-serif', Math.ceil(ctx.measureText(star.badge).width) + 14) : 0;
    const nameMax = NW - 42 - (star ? starW + 6 : 0);
    const metaMax = NW - 30 - (badge ? 56 : 0);
    const label = `${n.name}${n.thesis?.year ? (enCours ? ', en thèse depuis ' : ', thèse ') + n.thesis.year : ''}`;
    return `<g class="${cls}" data-id="${esc(n.id)}" tabindex="0" role="button" aria-label="${esc(label)}" transform="translate(${p.x - NW2},${p.y - H2})">
<rect class="card" width="${NW}" height="${NODE_H}" rx="12"/>
<circle cx="19" cy="24" r="6.5" fill="${discColor(n)}"/>
<text class="n" x="33" y="29">${esc(clip(n.name || '?', nameMax, FONT_N))}</text>
${enCours
  ? (() => { const lead = `En thèse depuis ${n.thesis.year || '?'}`; const rest = clip(' · ' + shortEtab(n.thesis.etab), Math.max(0, metaMax - (ctx.font = FONT_M, ctx.measureText(lead).width)), FONT_M);
      return `<text class="m" x="15" y="50"><tspan class="enct">${esc(lead)}</tspan>${esc(n.thesis.etab ? rest : '')}</text>`; })()
  : `<text class="m" x="15" y="50">${esc(clip(metaLine(n), metaMax, FONT_M))}</text>`}
${badge ? `<text class="b" x="${NW - 12}" y="50" text-anchor="end">${esc(badge)}</text>` : ''}
${star ? `<g class="starb"><title>${esc(star.why)}</title><rect x="${NW - 10 - starW}" y="11" width="${starW}" height="18" rx="9"/><text x="${NW - 10 - starW / 2}" y="24" text-anchor="middle">${esc(star.badge)}</text></g>` : ''}
</g>`;
  }).join('');

  els.svg.innerHTML = `<g id="vp">${labels}${eSvg}${nSvg}</g>`;
  if (state.hl) loadFame();
  applyT();
  if (fit) smartFit();
  highlight();
  els.empty.hidden = true;
  els.toolbar.hidden = false;
  if (state.list) renderList();
}

function applyT() {
  const vp = els.svg.querySelector('#vp');
  if (vp) vp.setAttribute('transform', `translate(${state.T.x},${state.T.y}) scale(${state.T.k})`);
}

// ---- transitions douces : state.T = vue affichée, state.G = vue visée
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
let animFrame = 0, animLast = 0;
function setNow(T) {
  if (els.svg.clientWidth) lastSize = { W: els.svg.clientWidth, H: els.svg.clientHeight };
  cancelAnimationFrame(animFrame); animFrame = 0;
  state.T = { ...T }; state.G = { ...T };
  applyT();
}
function animateTo(G) {
  if (reduceMotion.matches) return setNow(G);
  state.G = { ...G };
  if (animFrame) return;
  animLast = performance.now();
  const step = now => {
    const dt = Math.min(64, now - animLast); animLast = now;
    const a = 1 - Math.pow(0.8, dt / 16.7); // ~20 % du chemin restant par image à 60 i/s
    const T = state.T, Gl = state.G;
    // le zoom est interpolé en échelle logarithmique, le point visé reste fixe
    const k = Math.exp(Math.log(T.k) + (Math.log(Gl.k) - Math.log(T.k)) * a);
    const r = (k - T.k) / (Gl.k - T.k || 1);
    T.x += (Gl.x - T.x) * (Math.abs(Gl.k - T.k) > 1e-6 ? r : a);
    T.y += (Gl.y - T.y) * (Math.abs(Gl.k - T.k) > 1e-6 ? r : a);
    T.k = k;
    applyT();
    const done = Math.abs(Gl.k - T.k) / Gl.k < 0.001 && Math.abs(Gl.x - T.x) < 0.5 && Math.abs(Gl.y - T.y) < 0.5;
    if (done) { state.T = { ...Gl }; applyT(); animFrame = 0; }
    else animFrame = requestAnimationFrame(step);
  };
  animFrame = requestAnimationFrame(step);
}
// Quand la zone de l'arbre change de taille (fiche ouverte, fenêtre redimensionnée),
// le centre de la vue reste fixe. Appelée par un ResizeObserver et directement
// à l'ouverture / fermeture de la fiche.
let lastSize = null;
function syncSize() {
  const W = els.svg.clientWidth, H = els.svg.clientHeight;
  if (!W || !H) return;
  if (lastSize && state.graph) {
    const dx = (W - lastSize.W) / 2, dy = (H - lastSize.H) / 2;
    if (dx || dy) panBy(dx, dy);
  }
  lastSize = { W, H };
}
function panBy(dx, dy) {
  state.T.x += dx; state.T.y += dy;
  if (state.G) { state.G.x += dx; state.G.y += dy; }
  applyT();
}

// Vue initiale : la personne de départ au centre, à un zoom lisible.
function smartFit() {
  const T = fitTransform();
  const target = state.graph?.rootId && state.pos.get(state.graph.rootId);
  const W = els.svg.clientWidth, H = els.svg.clientHeight;
  const b = bounds(state.pos);
  if (!target) {
    const min = 0.62;
    if (T.k >= min) return setNow(T);
    const cx = (b.x0 + b.x1) / 2, cy = b.y0 + H / 2 / min - 40;
    return setNow({ k: min, x: W / 2 - min * cx, y: H / 2 - min * cy });
  }
  const k = Math.min(1, Math.max(0.62, T.k));
  let sy; // position verticale de la personne à l'écran
  if ((b.y1 - b.y0 + 60) * k <= H) sy = H / 2 + k * (target.y - (b.y0 + b.y1) / 2); // tout tient : arbre centré
  else {
    const above = target.y - b.y0, below = b.y1 - target.y;
    sy = H * (above < 10 ? 0.18 : below < 10 ? 0.82 : 0.5);
  }
  setNow({ k, x: W / 2 - k * target.x, y: sy - k * target.y });
}
function fitTransform() {
  const b = bounds(state.pos);
  const left = state.graphKind === 'person' ? 190 : 20;
  const W = els.svg.clientWidth || 800, H = els.svg.clientHeight || 600;
  const bw = b.x1 - b.x0 + left + 40, bh = b.y1 - b.y0 + 60;
  const k = Math.max(0.1, Math.min(W / bw, H / bh, 1.05));
  const cx = (b.x0 - left + b.x1 + 40) / 2, cy = (b.y0 + b.y1) / 2;
  return { k, x: W / 2 - k * cx, y: H / 2 - k * cy };
}
function fitView() { animateTo(fitTransform()); }
// Zoom autour du point (px, py) de l'écran ; `smooth` : transition animée.
function zoomAt(f, px, py, smooth = true) {
  const B = smooth && state.G ? state.G : state.T;
  const k = Math.min(3, Math.max(0.06, B.k * f));
  const G = { k, x: px - (px - B.x) * (k / B.k), y: py - (py - B.y) * (k / B.k) };
  smooth ? animateTo(G) : setNow(G);
}
function centerOn(id) {
  const p = state.pos.get(id);
  if (!p) return;
  const W = els.svg.clientWidth, H = els.svg.clientHeight;
  const k = (state.G || state.T).k;
  animateTo({ k, x: W / 2 - k * p.x, y: H / 2 - k * p.y });
}

function highlight() {
  const id = state.selected;
  els.svg.querySelectorAll('.edge').forEach(e => e.classList.toggle('hl', !!id && (e.dataset.f === id || e.dataset.t === id)));
  els.svg.querySelectorAll('.node').forEach(n => n.classList.toggle('sel', n.dataset.id === id));
}

// ---------- interactions : déplacement, zoom, pincement ----------
{
  const pts = new Map();
  let start = null, last = null, pinch = null;
  const local = e => { const r = els.svg.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  els.svg.addEventListener('pointerdown', e => {
    try { els.svg.setPointerCapture(e.pointerId); } catch { /* pointeur synthétique */ }
    pts.set(e.pointerId, local(e));
    if (pts.size === 1) { start = { ...local(e), node: e.target.closest('.node')?.dataset.id }; last = local(e); }
    if (pts.size === 2) { const [a, b] = [...pts.values()]; pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), m: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } }; start = null; }
  });
  els.svg.addEventListener('pointermove', e => {
    if (!pts.has(e.pointerId)) return;
    pts.set(e.pointerId, local(e));
    if (pts.size === 2 && pinch) {
      const [a, b] = [...pts.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y), m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      setNow(state.T);
      panBy(m.x - pinch.m.x, m.y - pinch.m.y);
      zoomAt(d / pinch.d, m.x, m.y, false);
      pinch = { d, m };
    } else if (pts.size === 1 && last) {
      const p = local(e);
      panBy(p.x - last.x, p.y - last.y); last = p;
      if (start && Math.hypot(p.x - start.x, p.y - start.y) > 6) { start.moved = true; els.svg.classList.add('dragging'); }
    }
  });
  const end = e => {
    if (!pts.has(e.pointerId)) return;
    pts.delete(e.pointerId);
    els.svg.classList.remove('dragging');
    if (pts.size < 2) pinch = null;
    if (!pts.size) {
      if (start && !start.moved && start.node) select(start.node);
      start = null; last = null;
    } else { last = [...pts.values()][0]; }
  };
  els.svg.addEventListener('pointerup', end);
  els.svg.addEventListener('pointercancel', end);
  els.svg.addEventListener('wheel', e => {
    e.preventDefault();
    const p = local(e);
    // molette normalisée (pixels / lignes / pages) et bornée : chaque cran zoome d'environ 10 %
    let d = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1);
    d = Math.max(-100, Math.min(100, d));
    zoomAt(Math.exp(-d * (e.ctrlKey ? 0.006 : 0.001)), p.x, p.y);
  }, { passive: false });
  els.svg.addEventListener('keydown', e => {
    const n = e.target.closest?.('.node');
    if (n && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); select(n.dataset.id); }
  });
  const mid = () => ({ x: els.svg.clientWidth / 2, y: els.svg.clientHeight / 2 });
  $('#z-in').onclick = () => { const m = mid(); zoomAt(1.3, m.x, m.y); };
  $('#z-out').onclick = () => { const m = mid(); zoomAt(1 / 1.3, m.x, m.y); };
  $('#z-fit').onclick = () => fitView();
  $('#v-list').onclick = () => toggleList(true);
  $('#undo').onclick = () => undo();
  $('#exp-svg').onclick = exportSvg;
  $('#copy-link').onclick = async () => {
    try { await navigator.clipboard.writeText(location.href); status('Lien copié', false, 2500); }
    catch { status(location.href, false, 8000); }
  };
  new ResizeObserver(() => syncSize()).observe(els.svg);
}

// ---------- fiche détaillée ----------
async function select(id) {
  const g = state.graph;
  if (!g || !g.nodes.has(id)) return;
  state.selected = id;
  highlight();
  openPanel();
  renderPanel();
  const n = g.nodes.get(id);
  if (n.source === 'theses' && !n.loaded) {
    try {
      await loadPerson(g, id);
      if (state.selected === id) { renderPanel(); render(false); }
    } catch { /* la fiche reste partielle */ }
  }
}
function openPanel() {
  els.panel.hidden = false;
  els.stage.classList.remove('nopanel');
  syncSize();
}
function closePanel() {
  els.panel.hidden = true;
  els.stage.classList.add('nopanel');
  syncSize();
  state.selected = null;
  highlight();
}

function personButton(id, label) {
  return `<button type="button" class="plink" data-go="${esc(id)}">${esc(label)}</button>`;
}

function renderPanel() {
  const g = state.graph, n = g?.nodes.get(state.selected);
  if (!n) return;
  const advisors = g.advisorsOf(n.id).map(id => g.nodes.get(id));
  const students = g.studentsOf(n.id).map(id => g.nodes.get(id));
  const t = n.thesis;
  const gl = state.graphKind === 'person' ? genSingular(n.gen) : '';
  const tags = [
    gl && `<span class="tag">${esc(gl)}</span>`,
    `<span class="tag">${esc(SOURCE_LABEL[n.source] || n.source)}</span>`,
    t?.enCours ? `<span class="tag acc">Thèse en préparation${t.year ? ' depuis ' + t.year : ''}</span>` : '',
  ].filter(Boolean).join(' ');

  let html = `<button type="button" class="close" aria-label="Fermer la fiche">×</button>
<h3>${esc(n.name || '?')}</h3><p class="sub">${tags}${lifespan(n) ? ' · ' + esc(lifespan(n)) : ''}</p>`;

  if (t) {
    html += `<h4>${t.enCours ? 'Thèse en préparation' : 'Thèse'}${t.external ? ` <small class="tag">${esc(t.external)}</small>` : ''}</h4>
<p class="titre">${esc(t.titre || 'Titre non renseigné')}</p>
<dl>
${t.discipline ? `<dt>Discipline</dt><dd>${esc(t.discipline)}</dd>` : ''}
${t.date ? `<dt>${t.enCours ? 'Inscription' : 'Soutenance'}</dt><dd>${esc(t.date)}${t.enCours ? ' (pas encore soutenue)' : ''}</dd>` : ''}
${t.etab ? `<dt>Établissement</dt><dd>${esc(t.etab)}</dd>` : ''}
${t.type && t.external === 'Sudoc' ? `<dt>Diplôme</dt><dd>${esc(t.type)}</dd>` : ''}
</dl>`;
    const others = [...(n.theses || []), ...(n.sudocTheses || [])].filter(x => x !== t && (x.id ? x.id !== t.id : x.sudoc !== t.sudoc));
    if (others.length) html += `<h4>Autres thèses</h4><ul>${others.map(o => `<li>${esc(o.titre)} <small>(${esc(o.year || '')})</small></li>`).join('')}</ul>`;
  } else if (n.source === 'theses' && n.loaded) {
    html += `<p class="sub">Pas de thèse de cette personne dans theses.fr${n.sudocUp ? ' ni dans le Sudoc' : ''} (soutenue avant 1985 ou hors de France, le plus souvent).</p>`;
  } else if (n.source === 'theses') {
    html += `<p class="sub"><span class="spin" style="display:inline-block;vertical-align:-2px"></span> Chargement de la fiche…</p>`;
  }

  // directeurs : ceux du graphe + ceux mentionnés par la thèse
  const dirIds = new Set(advisors.map(a => a.id));
  const extraDirs = (t?.directeurs || []).filter(d => !dirIds.has(d.id) && !advisors.some(a => api.nameKey(a.name) === api.nameKey(api.fullName(d))));
  if (advisors.length || extraDirs.length) {
    const kindTag = a => {
      const k = g.edges.get(a.id + '>' + n.id)?.kind;
      if (k === 'manual') return ` <small class="tag acc">ajouté</small> <button type="button" class="plink rm" data-rm="${esc(a.id)}">Retirer</button>`;
      if (k === 'wikidata' || k === 'probable') return ' <small class="tag">Wikidata</small>';
      if (k === 'datacite') return ' <small class="tag">DataCite</small>';
      if (k === 'mgp') return ' <small class="tag">Math. Genealogy</small>';
      const meta = g.edges.get(a.id + '>' + n.id)?.meta;
      if (k === 'sudoc') return ` <small class="tag">Sudoc</small>${meta?.sudoc ? ` <a class="plink" href="https://www.sudoc.fr/${esc(meta.sudoc)}" target="_blank" rel="noopener">notice</a>` : ''}`;
      if (k === 'archives') return ` <small class="tag">Archives</small>${meta?.role === 'co-encadrement' ? ' <small>(co-encadrement)</small>' : ''}`;
      return '';
    };
    html += `<h4>Encadrement de la thèse</h4><ul>${advisors.map(a => `<li>${personButton(a.id, a.name)}${kindTag(a)}</li>`).join('')}
${extraDirs.map(d => `<li>${esc(api.fullName(d))}</li>`).join('')}</ul>`;
  }
  if (n.source === 'theses' && state.graphKind !== 'lab') {
    html += `<div class="addenc"><button type="button" class="plink" data-act="addenc">+ Ajouter un encadrant ou une encadrante</button>
<div class="addenc-form" hidden><label for="enc-in" class="sr-only">Encadrant à ajouter</label><input id="enc-in" type="search" placeholder="Prénom et nom de l'encadrant" autocomplete="off"><ul id="enc-s" class="suggest" role="listbox" hidden></ul>
<p class="sub">Pour un co-encadrant absent de theses.fr. L'ajout est gardé dans ce navigateur.</p></div></div>`;
  }
  const arch = advisors.map(a => g.edges.get(a.id + '>' + n.id)).filter(e => e?.kind === 'archives' && e.meta);
  if (arch.length) {
    html += `<p class="srcnote">${arch.map(e => `<b>${esc(e.meta.encadrantNom)}</b>${e.meta.these ? ` — ${esc(e.meta.these)}${e.meta.annee ? ` (${e.meta.annee})` : ''}` : ''}. Source : ${e.meta.src?.url ? `<a href="${esc(e.meta.src.url)}" target="_blank" rel="noopener">${esc(e.meta.src.titre)}</a>` : esc(e.meta.src?.titre || e.meta.source)}`).join('<br>')}</p>`;
  }
  if (n.extThesis && advisors.some(a => g.edges.get(a.id + '>' + n.id)?.kind === 'datacite')) {
    html += `<p class="warn">Thèse retrouvée dans DataCite d'après le nom (thèse unique, année cohérente). Vérifiez la notice : <a href="https://doi.org/${esc(n.extThesis.doi)}" target="_blank" rel="noopener">${esc(n.extThesis.doi)}</a>${n.extThesis.publisher ? ` (${esc(n.extThesis.publisher)})` : ''}.</p>`;
  }
  if (n.wdMatch === 'nom' && advisors.some(a => a.source === 'wikidata')) {
    html += `<p class="warn">Directeur trouvé sur Wikidata en rapprochant le nom « ${esc(n.name)} » : vérifiez qu'il s'agit bien de la même personne.</p>`;
  }

  const nbDoc = Math.max(n.nbDoctorants || 0, students.length);
  if (nbDoc) {
    const shown = students.slice(0, 40);
    html += `<h4>Doctorants (${nbDoc})</h4><ul>${shown.map(s => `<li>${personButton(s.id, s.name)} <small>${esc(s.thesis?.year || '')}${s.thesis?.enCours ? ' · en cours' : ''}</small></li>`).join('')}</ul>`;
    if (students.length > shown.length) html += `<p class="sub">et ${students.length - shown.length} autres sur l'arbre.</p>`;
  }

  const fame = fameOf(n);
  if (state.hl && fame && fame.sitelinks >= api.FAME_SITELINKS && !fame.awards.length && !fame.eponyms) {
    html += `<h4>Notoriété</h4><p class="sub">Article Wikipédia en ${fame.sitelinks} langues.</p>`;
  }
  if (state.hl && fame && (fame.awards.length || fame.eponyms)) {
    if (fame.awards.length) html += `<h4>Distinctions</h4><ul>${fame.awards.map(a => `<li>${esc(a.label)}${a.year ? ` (${a.year})` : ''}</li>`).join('')}</ul>`;
    if (fame.eponyms) html += `<h4>À son nom (${fame.eponyms})</h4><p class="sub">${esc(fame.examples.join(' · '))}${fame.eponyms > fame.examples.length ? '…' : ''}</p>`;
  }
  const acts = [];
  if ((n.source === 'theses' || n.id.startsWith('wd:')) && n.id !== g.rootId) acts.push(`<button type="button" class="btn primary" data-act="root">Construire l'arbre ${esc(de(n.name))}</button>`);
  if (n.source === 'theses' && !n.expanded && (n.nbDoctorants || !n.loaded) && students.length < (n.nbDoctorants || 1)) acts.push(`<button type="button" class="btn" data-act="down">Afficher ses doctorants${n.nbDoctorants ? ` (${n.nbDoctorants})` : ''}</button>`);
  else if (state.graphKind !== 'lab' && (!n.expanded || (n.mgp && !n.mgpDescDone && els.wd.checked))) acts.push(`<button type="button" class="btn" data-act="down">Chercher ses doctorants</button>`);
  if (!n.upExpanded && state.graphKind !== 'lab') {
    acts.push(`<button type="button" class="btn" data-act="up1">Afficher ses encadrants de thèse</button>`);
    acts.push(`<button type="button" class="btn" data-act="up">Remonter toute sa lignée</button>`);
  }
  const anchor = n.id === g.rootId || g.focus?.includes(n.id);
  if (!anchor) acts.push(`<button type="button" class="btn danger" data-act="prune">Supprimer cette branche</button>`);
  if (g.nodes.size > 2) acts.push(`<button type="button" class="btn" data-act="keep">Ne garder que sa lignée</button>`);
  const starred = state.hl && !!starOfRaw(n);
  acts.push(`<button type="button" class="btn" data-act="star">${starred ? '☆ Retirer la mise en valeur' : '★ Mettre en valeur'}</button>`);
  if (acts.length) html += `<div class="actions">${acts.join('')}</div>`;

  const links = [];
  const onThesesFr = !(n.loaded && !(n.theses || []).length && !(n.directed || []).length);
  if (n.source === 'theses' && !n.id.startsWith('these:') && onThesesFr) links.push(`<a href="https://theses.fr/${encodeURIComponent(n.id)}" target="_blank" rel="noopener">Fiche theses.fr</a>`);
  if (t?.id) links.push(`<a href="https://theses.fr/${encodeURIComponent(t.id)}" target="_blank" rel="noopener">La thèse</a>`);
  if (n.hasIdref) links.push(`<a href="https://www.idref.fr/${encodeURIComponent(n.id)}" target="_blank" rel="noopener">IdRef</a>`);
  if (n.wikidata) links.push(`<a href="https://www.wikidata.org/wiki/${encodeURIComponent(n.wikidata)}" target="_blank" rel="noopener">Wikidata</a>`);
  if (t?.sudoc) links.push(`<a href="https://www.sudoc.fr/${esc(t.sudoc)}" target="_blank" rel="noopener">Notice Sudoc de la thèse</a>`);
  if (t?.doi) links.push(`<a href="https://doi.org/${esc(t.doi)}" target="_blank" rel="noopener">Thèse (DOI)</a>`);
  if (n.orcid) links.push(`<a href="https://orcid.org/${esc(n.orcid)}" target="_blank" rel="noopener">ORCID</a>`);
  if (n.mgp) links.push(`<a href="https://www.mathgenealogy.org/id.php?id=${encodeURIComponent(n.mgp)}" target="_blank" rel="noopener">Mathematics Genealogy</a>`);
  if (links.length) html += `<div class="links">${links.join('')}</div>`;

  els.panel.innerHTML = html;
}

els.panel.addEventListener('click', async e => {
  if (e.target.closest('.close')) return closePanel();
  const go = e.target.closest('[data-go]');
  if (go) { select(go.dataset.go); centerOn(go.dataset.go); return; }
  const rm = e.target.closest('[data-rm]');
  if (rm) {
    removeManualAdvisor(state.graph, state.selected, rm.dataset.rm);
    render(false); renderPanel();
    return;
  }
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (!act) return;
  if (act === 'addenc') {
    const form = els.panel.querySelector('.addenc-form');
    form.hidden = false;
    const studentId = state.selected;
    personPicker($('#enc-in'), $('#enc-s'), async it => {
      if (it.id === studentId) return;
      status('Ajout de l\'encadrant et de sa lignée…', true);
      try {
        await addManualAdvisor(state.graph, studentId, { id: it.id, name: it.title, nom: it.nom, prenom: it.prenom }, els.wd.checked);
        render(false);
        if (state.selected === studentId) renderPanel();
        status('Encadrant ajouté', false, 2500);
      } catch (err) { status(err.message || 'Erreur', false, 5000); }
    });
    $('#enc-in').focus();
    return;
  }
  const g = state.graph, id = state.selected;
  if (act === 'root') { location.hash = 'p=' + encodeURIComponent(id); return; }
  if (act === 'star') { toggleStar(g.nodes.get(id)); return; }
  if (act === 'prune' || act === 'keep') {
    const removed = act === 'prune' ? pruneBranch(id) : keepLineage(id);
    if (act === 'prune') closePanel(); else renderPanel();
    render(false);
    if (state.graphKind === 'person') summarizePerson();
    status(`${removed} personne${removed > 1 ? 's' : ''} retirée${removed > 1 ? 's' : ''} de l'arbre`, false, 5000);
    return;
  }
  const btn = e.target.closest('button');
  btn.disabled = true;
  try {
    if (act === 'down') {
      status('Chargement des doctorants…', true);
      const before = g.nodes.size;
      await addDescendants(g, id, 1, undefined, { external: els.wd.checked });
      g.nodes.get(id) && (g.nodes.get(id).expanded = true);
      const n = g.nodes.get(id);
      if (els.wd.checked && n?.mgp && !n.mgpDescDone) {
        render(false); renderPanel();
        status('Mathematics Genealogy Project : recherche de ses doctorants (jusqu\'à une minute)…', true);
        await enrichDescendantsWithMgp(g, [id], n.gen + 1);
      }
      if (g.nodes.size === before) status('Aucun doctorant trouvé dans les sources consultées', false, 4000);
    }
    if (act === 'up' || act === 'up1') {
      status('Recherche des encadrants…', true);
      const before = g.nodes.size;
      await addAdvisors(g, id, els.wd.checked, act === 'up1' ? 1 : Infinity);
      g.nodes.get(id).upExpanded = true;
      if (g.nodes.size === before) status('Aucun encadrant trouvé dans theses.fr ni Wikidata', false, 4000);
    }
    render(false);
    renderPanel();
    if (!/Aucun/.test(els.status.textContent)) status('');
  } catch (err) { status(err.message || 'Erreur de chargement', false, 5000); btn.disabled = false; }
});

// ---------- suppression de branches (avec annulation) ----------
function snapshot() {
  const g = state.graph;
  state.hist.push({ graph: g, nodes: new Map(g.nodes), edges: new Map(g.edges) });
  if (state.hist.length > 30) state.hist.shift();
  $('#undo').hidden = false;
}
function dropNodes(g, ids) {
  for (const [k, e] of [...g.edges]) if (ids.has(e.from) || ids.has(e.to)) g.edges.delete(k);
  for (const id of ids) g.nodes.delete(id);
  if (ids.has(state.selected)) state.selected = null;
  return ids.size;
}
// Retire une personne et tout ce qui n'est plus relié à la personne de départ (ou aux membres
// du groupe) sans passer par elle : ses ancêtres propres et ses descendants.
function pruneBranch(id) {
  const g = state.graph;
  snapshot();
  const anchors = [g.rootId, ...(g.focus || [])].filter(x => x && x !== id && g.nodes.has(x));
  const reach = new Set();
  if (anchors.length) {
    const adj = new Map();
    for (const e of g.edges.values()) {
      if (e.from === id || e.to === id) continue;
      (adj.get(e.from) || adj.set(e.from, []).get(e.from)).push(e.to);
      (adj.get(e.to) || adj.set(e.to, []).get(e.to)).push(e.from);
    }
    const q = [...anchors];
    anchors.forEach(a => reach.add(a));
    while (q.length) for (const m of adj.get(q.shift()) || []) if (!reach.has(m)) { reach.add(m); q.push(m); }
  } else {
    // graphe de laboratoire : la personne et ses descendants
    const q = [id]; reach.add('__');
    const sub = new Set([id]);
    while (q.length) for (const s of g.studentsOf(q.shift())) if (!sub.has(s)) { sub.add(s); q.push(s); }
    return dropNodes(g, sub);
  }
  return dropNodes(g, new Set([...g.nodes.keys()].filter(k => !reach.has(k))));
}
// Ne garde que la personne, tous ses ancêtres et tous ses descendants.
function keepLineage(id) {
  const g = state.graph;
  snapshot();
  const keep = new Set([id]);
  for (const dir of ['advisorsOf', 'studentsOf']) {
    const q = [id];
    while (q.length) for (const m of g[dir](q.shift())) if (!keep.has(m)) { keep.add(m); q.push(m); }
  }
  return dropNodes(g, new Set([...g.nodes.keys()].filter(k => !keep.has(k))));
}
function undo() {
  const h = state.hist.pop();
  if (!h || h.graph !== state.graph) { state.hist = []; $('#undo').hidden = true; return; }
  h.graph.nodes = h.nodes; h.graph.edges = h.edges;
  $('#undo').hidden = !state.hist.length;
  render(false);
  if (state.graphKind === 'person') summarizePerson();
  if (state.selected && h.graph.nodes.has(state.selected)) renderPanel();
  status('Suppression annulée', false, 3000);
}

// ---------- vue liste ----------
function toggleList(on) {
  state.list = on;
  els.canvas.hidden = on;
  els.listview.hidden = !on;
  if (on) { closePanel(); renderList(); } else { render(true); }
}
function renderList() {
  const g = state.graph;
  if (!g) return;
  const gens = new Map();
  for (const n of g.nodes.values()) { if (!gens.has(n.gen)) gens.set(n.gen, []); gens.get(n.gen).push(n); }
  const order = [...gens.keys()].sort((a, b) => a - b);
  const html = order.map(gen => {
    const title = state.graphKind === 'group' ? `Rangée ${gen - Math.min(...order) + 1}` : state.graphKind === 'kin' ? (gen === 0 ? 'Ancêtre commun' : `${gen}ᵉ génération après l'ancêtre commun`)
      : gen === 0 && state.graphKind === 'person' ? 'Personne de départ' : (genLabel(gen) || `Génération ${gen + 1}`);
    const rows = gens.get(gen).sort((a, b) => (a.thesis?.year || a.born || 0) - (b.thesis?.year || b.born || 0)).map(n => {
      const adv = g.advisorsOf(n.id).map(id => g.nodes.get(id)?.name).filter(Boolean);
      const sub = [metaLine(n), n.thesis?.discipline, adv.length ? 'dir. ' + adv.join(', ') : ''].filter(Boolean).join(' · ');
      return `<button type="button" class="row" data-id="${esc(n.id)}"><i class="dot" style="background:${discColor(n)}"></i><div><b>${esc(n.name)}</b><span>${esc(sub)}</span>${n.thesis?.titre ? `<span>${esc(n.thesis.titre)}</span>` : ''}</div></button>`;
    }).join('');
    return `<section class="gen"><h3>${esc(title)} (${gens.get(gen).length})</h3>${rows}</section>`;
  }).join('');
  els.listview.innerHTML = `<p><button type="button" class="btn" id="back-tree">Revenir à l'arbre</button></p>${html}`;
}
els.listview.addEventListener('click', e => {
  if (e.target.closest('#back-tree')) return toggleList(false);
  const r = e.target.closest('.row');
  if (r) { toggleList(false); select(r.dataset.id); centerOn(r.dataset.id); }
});

// ---------- export SVG ----------
function exportSvg() {
  const src = els.svg;
  const clone = src.cloneNode(true);
  const props = ['fill', 'stroke', 'stroke-width', 'stroke-dasharray', 'font-family', 'font-size', 'font-weight', 'font-style'];
  const a = src.querySelectorAll('*'), b = clone.querySelectorAll('*');
  a.forEach((el, i) => {
    const cs = getComputedStyle(el);
    b[i].setAttribute('style', props.map(p => `${p}:${cs.getPropertyValue(p)}`).join(';'));
  });
  const bb = bounds(state.pos);
  const pad = 30, left = state.graphKind === 'person' ? 190 : 0;
  clone.querySelector('#vp').removeAttribute('transform');
  const x = bb.x0 - pad - left, y = bb.y0 - pad, w = bb.x1 - bb.x0 + 2 * pad + left, h = bb.y1 - bb.y0 + 2 * pad;
  clone.setAttribute('viewBox', `${x} ${y} ${w} ${h}`);
  clone.setAttribute('width', w); clone.setAttribute('height', h);
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  clone.removeAttribute('class');
  const bg = getComputedStyle(els.canvas).backgroundColor;
  clone.insertAdjacentHTML('afterbegin', `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${bg}"/>`);
  const blob = new Blob([new XMLSerializer().serializeToString(clone)], { type: 'image/svg+xml' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  const root = state.graph?.nodes.get(state.graph.rootId);
  link.href = url;
  link.download = `genealogie-${norm(root?.name || 'these').replace(/[^a-z0-9]+/g, '-')}.svg`;
  document.body.appendChild(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

// ---------- résumé ----------
function summarizePerson() {
  const g = state.graph, root = g?.nodes.get(g.rootId);
  if (!root) return;
  const nodes = [...g.nodes.values()];
  const minGen = Math.min(...nodes.map(n => n.gen));
  const oldest = nodes.filter(n => n.gen === minGen).sort((a, b) => (a.born || a.thesis?.year || 9999) - (b.born || b.thesis?.year || 9999))[0];
  const nbAnc = nodes.filter(n => n.gen < 0).length, nbDesc = nodes.filter(n => n.gen > 0).length;
  const parts = [];
  if (minGen < 0) parts.push(`${-minGen} génération${minGen < -1 ? 's' : ''} d'ancêtres (${nbAnc} personne${nbAnc > 1 ? 's' : ''})`);
  else parts.push('aucun directeur de thèse trouvé');
  if (nbDesc) parts.push(`${nbDesc} descendant${nbDesc > 1 ? 's' : ''}`);
  if (oldest && minGen < -1) {
    const when = oldest.born ? `né·e en ${oldest.born}` : oldest.thesis?.year ? `thèse en ${oldest.thesis.year}` : '';
    parts.push(`ancêtre le plus lointain : ${oldest.name}${when ? ' (' + when + ')' : ''}`);
  }
  if (g.truncated) parts.push(`descendance limitée aux ${nbDesc} premières personnes`);
  els.summary.innerHTML = `<h2>Lignée ${esc(de(root.name))}</h2><p>${esc(parts.join(' · '))}</p>`;
  document.title = `${root.name} · Généalogie de thèse`;
}

// ---------- chargement d'un arbre ----------
const genValue = sel => (sel.value === 'all' ? Infinity : +sel.value);
async function showPerson(id) {
  setMode('person', false);
  const seq = ++state.seq;
  state.graphKind = 'person';
  state.selected = null;
  closePanel();
  if (state.list) toggleList(false);
  els.svg.innerHTML = '';
  els.empty.hidden = true;
  els.summary.innerHTML = '';
  status('Chargement de la personne…', true);
  let lastFit = 0;
  try {
    const g = await build(id, {
      up: genValue(els.up), down: genValue(els.down), wikidata: els.wd.checked, mgp: false,
      onProgress: (msg, g) => {
        if (seq !== state.seq) return;
        state.graph = g;
        status(msg, true);
        const now = performance.now();
        if (now - lastFit > 250) { lastFit = now; render(true); summarizePerson(); }
      },
    });
    if (seq !== state.seq) return;
    state.graph = g;
    render(true);
    summarizePerson();
    status('');
    if (!matchMedia('(max-width: 900px)').matches) {
      select(g.rootId);
    }
    // doctorants recensés par le Mathematics Genealogy Project, ajoutés après coup (réponses lentes)
    const maxDown = genValue(els.down);
    const mgpDesc = [...g.nodes.values()].filter(n => n.gen >= 0 && n.gen < maxDown && n.mgp && !n.mgpDescDone).sort((a, b) => a.gen - b.gen).map(n => n.id);
    if (els.wd.checked && maxDown > 0 && mgpDesc.length) {
      status('Mathematics Genealogy Project : recherche de doctorants supplémentaires (jusqu\'à une minute)…', true);
      const added = await enrichDescendantsWithMgp(g, mgpDesc, maxDown, (n, done) => {
        if (seq === state.seq) status(`Mathematics Genealogy Project : descendance de ${n.name}, ${done} fiche${done > 1 ? 's' : ''} lue${done > 1 ? 's' : ''}…`, true);
      });
      if (seq !== state.seq || state.graph !== g) return;
      if (added) { render(false); summarizePerson(); if (state.selected) renderPanel(); }
      status(added ? `${added} doctorant${added > 1 ? 's' : ''} ou descendant${added > 1 ? 's' : ''} ajouté${added > 1 ? 's' : ''} grâce au Mathematics Genealogy Project` : '', false, 6000);
    }
    // lignées du Mathematics Genealogy Project, complétées après coup (réponses lentes)
    if (els.wd.checked && [...g.nodes.values()].some(n => n.mgp && !g.advisorsOf(n.id).length)) {
      status('Mathematics Genealogy Project : recherche d\'ancêtres supplémentaires (jusqu\'à une minute)…', true);
      const added = await enrichWithMgp(g, -genValue(els.up), (n, done) => {
        if (seq === state.seq) status(`Mathematics Genealogy Project : lignée de ${n.name}, ${done} fiche${done > 1 ? 's' : ''} lue${done > 1 ? 's' : ''}…`, true);
      });
      if (seq !== state.seq || state.graph !== g) return;
      if (added) { render(false); summarizePerson(); if (state.selected) renderPanel(); }
      status(added ? `${added} ancêtre${added > 1 ? 's' : ''} ajouté${added > 1 ? 's' : ''} grâce au Mathematics Genealogy Project` : '', false, 6000);
    }
  } catch (err) {
    if (seq !== state.seq) return;
    status('');
    state.graph = null;
    els.svg.innerHTML = '';
    els.toolbar.hidden = true;
    els.empty.hidden = false;
    els.empty.innerHTML = `<div><h2>Impossible de construire l'arbre</h2><p class="error">${esc(err.message || 'Erreur inconnue')}</p>
<p>${err.kind === 'notfound' ? 'Essayez une autre orthographe ou une autre personne.' : 'La page interroge theses.fr en direct : quand leur service est en panne, elle ne peut rien afficher. Vous pouvez vérifier sur <a href="https://theses.fr" target="_blank" rel="noopener">theses.fr</a>.'}</p></div>`;
  }
}

// ---------- laboratoire ----------
async function showLab(lab) {
  lab.kind = lab.kind || 'lab';
  state.curLimit = 0; state.labLimit = 0;
  setMode(lab.kind, false);
  const seq = ++state.seq;
  els.viewPerson.hidden = true;
  els.summary.innerHTML = '';
  els.lab.innerHTML = `<p class="status" style="position:static;display:inline-flex"><span class="spin"></span><span id="lab-prog">Chargement des thèses ${ORG[lab.kind].of}…</span></p>`;
  try {
    const { theses, totalHits } = await api.labTheses(lab, (n, total) => {
      const el = $('#lab-prog');
      if (el && seq === state.seq) el.textContent = `Chargement des thèses : ${n} / ${total}`;
    });
    if (seq !== state.seq) return;
    if (!lab.nom) {
      for (const t of theses) for (const p of api.ORG_FIELDS[lab.kind].list(t)) if (p.ppn === lab.ppn) lab.nom = p.nom;
    }
    state.labData = { lab, theses, totalHits, graph: labGraph(theses) };
    renderLab();
  } catch (err) {
    if (seq !== state.seq) return;
    els.lab.innerHTML = `<p class="error">${esc(err.message || 'Erreur de chargement')}</p>`;
  }
}

function renderLab(filter = '') {
  const { lab, theses, totalHits, graph: g } = state.labData;
  const O = ORG[lab.kind || 'lab'];
  const infos = theses.map(t => ({ year: api.yearOf(t.dateSoutenance || t.datePremiereInscriptionDoctorat), enCours: /cours/i.test(t.status || '') }));
  const sout = infos.filter(i => !i.enCours), enc = infos.length - sout.length;
  const years = sout.map(i => i.year).filter(Boolean);
  const y0 = Math.min(...years), y1 = Math.max(...years);
  const dirs = [...g.nodes.values()].filter(n => g.studentsOf(n.id).length).length;
  document.title = `${lab.nom || O.one} · Généalogie de thèse`;

  let hist = '';
  if (years.length) {
    const counts = new Map();
    for (const y of years) counts.set(y, (counts.get(y) || 0) + 1);
    const max = Math.max(...counts.values());
    const bars = [];
    for (let y = y0; y <= y1; y++) bars.push(`<div style="height:${((counts.get(y) || 0) / max) * 100}%" title="${y} : ${counts.get(y) || 0} thèse(s)"></div>`);
    hist = `<div class="hist"><h3>Thèses soutenues par année</h3><div class="bars" role="img" aria-label="Histogramme des soutenances de ${y0} à ${y1}">${bars.join('')}</div><div class="axis"><span>${y0}</span><span>${y1}</span></div></div>`;
  }

  // lignées : directeurs sans directeur dans le labo, classés par taille de descendance
  const descCount = new Map();
  const countDesc = (id, seen = new Set()) => {
    if (seen.has(id)) return 0;
    seen.add(id);
    let c = 0;
    for (const s of g.studentsOf(id)) c += 1 + countDesc(s, seen);
    return c;
  };
  const roots = [...g.nodes.values()].filter(n => !g.advisorsOf(n.id).length && g.studentsOf(n.id).length);
  for (const r of roots) descCount.set(r.id, countDesc(r.id));
  roots.sort((a, b) => descCount.get(b.id) - descCount.get(a.id));

  const f = norm(filter);
  const names = (id, seen = new Set()) => {
    if (seen.has(id)) return '';
    seen.add(id);
    return norm(g.nodes.get(id).name) + ' ' + g.studentsOf(id).map(s => names(s, seen)).join(' ');
  };
  const shown = (f ? roots.filter(r => names(r.id).includes(f)) : roots);
  const treeHtml = (id, seen) => {
    const kids = g.studentsOf(id).filter(s => !seen.has(s));
    if (!kids.length) return '';
    kids.forEach(k => seen.add(k));
    const items = kids.map(k => g.nodes.get(k)).sort((a, b) => (a.thesis?.year || 0) - (b.thesis?.year || 0)).map(k =>
      `<li><button type="button" data-p="${esc(k.id)}">${esc(k.name)}</button> <small>${esc(k.thesis?.year || '')}${k.thesis?.enCours ? ' · en cours' : ''}</small>${treeHtml(k.id, seen)}</li>`).join('');
    return `<ul>${items}</ul>`;
  };
  const limit = state.labLimit || 40;
  const lignees = shown.slice(0, limit).map((r, i) => `<details class="lignee"${i < 3 && !f ? ' open' : ''}${f ? ' open' : ''}>
<summary><b>${esc(r.name)}</b><span>${descCount.get(r.id)} descendant${descCount.get(r.id) > 1 ? 's' : ''} ${O.in}</span></summary>
<div class="tree"><button type="button" data-p="${esc(r.id)}" class="plink">Voir l'arbre complet ${esc(de(r.name))}</button>${treeHtml(r.id, new Set([r.id]))}</div></details>`).join('');

  // doctorants actuels (thèses en préparation)
  const current = theses.filter(t => /cours/i.test(t.status || ''))
    .map(t => ({ t, y: api.yearOf(t.datePremiereInscriptionDoctorat), d: t.datePremiereInscriptionDoctorat || '' }))
    .sort((a, b) => (b.y || 0) - (a.y || 0));
  const curLimit = state.curLimit || 30;
  const curRow = ({ t, y }) => {
    const a = (t.auteurs || [])[0] || {};
    const pid = a.ppn || 'these:' + t.id;
    const dirs = (t.directeurs || []).map(d => api.fullName(d)).join(', ');
    return `<li><button type="button" data-p="${esc(pid)}">${esc(api.fullName(a) || 'Doctorant·e')}</button> <small>${y ? `inscrit·e en ${y}` : ''}${dirs ? ` · dir. ${esc(dirs)}` : ''}</small></li>`;
  };
  const currentHtml = current.length ? `<div class="lignees"><h3>Doctorants actuels (${current.length})</h3>
<ul class="tree" style="padding-left:6px">${current.slice(0, curLimit).map(curRow).join('')}</ul>
${current.length > curLimit ? `<button type="button" class="btn" id="cur-more">Afficher les ${current.length - curLimit} autres</button>` : ''}</div>` : '';

  const links = [lab.ppn && `<a href="https://theses.fr/${encodeURIComponent(lab.ppn)}" target="_blank" rel="noopener">Page theses.fr</a>`,
    lab.ppn && `<a href="https://www.idref.fr/${encodeURIComponent(lab.ppn)}" target="_blank" rel="noopener">IdRef</a>`].filter(Boolean).join(' · ');

  els.lab.innerHTML = `<div class="labhead"><h2>${esc(lab.nom || O.one)}</h2><div class="links">${links}</div></div>
<div class="figs">
<div class="fig"><b>${totalHits}</b><span>thèses liées${theses.length < totalHits ? ` (${theses.length} analysées)` : ''}</span></div>
<div class="fig"><b>${sout.length}</b><span>soutenues</span></div>
<div class="fig"><b>${enc}</b><span>en préparation</span></div>
<div class="fig"><b>${dirs}</b><span>directeurs et directrices</span></div>
${years.length ? `<div class="fig"><b>${y0}–${y1}</b><span>période des soutenances</span></div>` : ''}
</div>
${hist}
${currentHtml}
<div class="lignees"><h3>Lignées ${O.of}</h3>
<div class="tools"><label class="sr-only" for="lab-filter">Filtrer par nom</label><input id="lab-filter" type="search" placeholder="Filtrer par nom" value="${esc(filter)}"><button type="button" class="btn" id="lab-graph">Voir le graphe ${O.of}</button></div>
${lignees || '<p class="sub">Aucune lignée ne correspond.</p>'}
${shown.length > limit ? `<button type="button" class="btn" id="lab-more">Afficher les ${shown.length - limit} autres lignées</button>` : ''}
</div>`;
  els.summary.innerHTML = '';
}

els.lab.addEventListener('click', e => {
  const p = e.target.closest('[data-p]');
  if (p) { location.hash = 'p=' + encodeURIComponent(p.dataset.p); return; }
  if (e.target.closest('#cur-more')) { state.curLimit = 100000; renderLab($('#lab-filter').value); return; }
  if (e.target.closest('#lab-more')) { state.labLimit = (state.labLimit || 40) + 60; renderLab($('#lab-filter').value); return; }
  if (e.target.closest('#lab-graph')) {
    state.graph = state.labData.graph;
    state.graph.rootId = null;
    state.graphKind = 'lab';
    state.selected = null;
    els.viewPerson.hidden = false;
    closePanel();
    if (state.list) toggleList(false);
    render(true);
    status(`${state.graph.nodes.size} personnes, ${state.graph.edges.size} liens de direction`, false, 5000);
    els.viewPerson.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
});
let filterTimer;
els.lab.addEventListener('input', e => {
  if (e.target.id !== 'lab-filter') return;
  clearTimeout(filterTimer);
  filterTimer = setTimeout(() => {
    const v = e.target.value, pos = e.target.selectionStart;
    renderLab(v);
    const inp = $('#lab-filter'); inp.focus(); inp.setSelectionRange(pos, pos);
  }, 250);
});

// ---------- recherche et suggestions ----------
let sugItems = [], sugIndex = -1, sugTimer, sugSeq = 0;
function showSuggest(items, info) {
  sugItems = items; sugIndex = -1;
  const html = items.map((it, i) => `<li role="option" id="sug-${i}" data-i="${i}" aria-selected="false"><span class="nm">${esc(it.title)}</span><span class="meta">${esc(it.meta)}</span></li>`).join('')
    + (info ? `<li class="info" role="presentation">${esc(info)}</li>` : '');
  els.suggest.innerHTML = html;
  els.suggest.hidden = !html;
  els.q.setAttribute('aria-expanded', String(!!html));
}
function hideSuggest() { els.suggest.hidden = true; els.q.setAttribute('aria-expanded', 'false'); }
function moveSug(d) {
  if (!sugItems.length) return;
  sugIndex = (sugIndex + d + sugItems.length) % sugItems.length;
  els.suggest.querySelectorAll('[role=option]').forEach((li, i) => li.setAttribute('aria-selected', String(i === sugIndex)));
  els.q.setAttribute('aria-activedescendant', 'sug-' + sugIndex);
  els.suggest.querySelector(`#sug-${sugIndex}`)?.scrollIntoView({ block: 'nearest' });
}
function choose(i) {
  const it = sugItems[i];
  if (!it) return;
  hideSuggest();
  els.q.blur();
  if (location.hash.slice(1) === it.hash) route(); // même cible : recharge
  else location.hash = it.hash;
}

function personItems(res) {
  // theses.fr garde parfois, à côté de la fiche IdRef d'une personne, des fiches sans identifiant
  // pour ses rôles de jury ou de direction : on ne garde une fiche sans IdRef que si la personne
  // y est autrice d'une thèse qui n'est pas déjà rattachée à une fiche IdRef du même nom.
  const all = res.personnes || [];
  const withIdref = all.filter(p => p.has_idref);
  const kept = all.filter(p => {
    if (p.has_idref) return true;
    if (!(p.roles?.['Auteur / Autrice'] > 0)) return false;
    const twin = withIdref.find(q => api.nameKey(api.fullName(q)) === api.nameKey(api.fullName(p)));
    return !(twin && (p.theses || []).every(t => (twin.theses || []).includes(t)));
  });
  return kept.map(p => {
    const r = p.roles || {};
    const aut = r['Auteur / Autrice'] || 0, dir = r['Directeur / Directrice'] || 0;
    const roles = [aut ? `${aut} thèse${aut > 1 ? 's' : ''}` : '', dir ? `${dir} thèse${dir > 1 ? 's' : ''} dirigée${dir > 1 ? 's' : ''}` : ''].filter(Boolean).join(', ');
    return {
      title: api.fullName(p),
      meta: [roles, (p.disciplines || [])[0], (p.etablissements || [])[0]].filter(Boolean).join(' · '),
      hash: 'p=' + encodeURIComponent(api.personId(p)),
      id: api.personId(p), nom: p.nom, prenom: p.prenom,
    };
  });
}
// Chaque mot tapé doit être le début d'un mot du nom (dans n'importe quel ordre) :
// la recherche plein texte de theses.fr renvoie sinon des personnes sans rapport avec le nom.
function nameMatches(title, q) {
  const tw = norm(title).split(/[\s\-'’.]+/).filter(Boolean);
  return norm(q).split(/[\s\-'’.]+/).filter(Boolean).every(w => tw.some(t => t.startsWith(w)));
}
// Ressemblance tolérante (fautes de frappe) : chaque mot tapé ressemble au début d'un mot du nom.
function lev(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++)
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}
function fuzzyNameMatches(names, q) {
  const qw = norm(q).split(/[\s\-'’.]+/).filter(Boolean);
  return names.some(name => {
    const tw = norm(name).split(/[\s\-'’.]+/).filter(Boolean);
    return qw.every(w => tw.some(t => t.startsWith(w) || (w.length >= 4 && lev(w, t.slice(0, w.length + 1)) <= (w.length >= 7 ? 2 : 1))));
  });
}
// Suggestions de personnes : recherche theses.fr (fiches détaillées) + autocomplétion, filtrées sur le nom.
async function personSuggestions(q, max = 8) {
  // le dernier mot est peut-être incomplet : on cherche aussi sans lui (doctorants sans IdRef,
  // absents de l'autocomplétion de theses.fr), puis on filtre sur le début des noms
  const words = q.trim().split(/\s+/);
  const [res, res2, comp, wd] = await Promise.all([
    api.searchPersons(q, 20).catch(() => ({ totalHits: 0, personnes: [] })),
    words.length > 1 ? api.searchPersons(words.slice(0, -1).join(' '), 50).catch(() => ({ personnes: [] })) : { personnes: [] },
    api.completePersons(q),
    q.trim().length >= 4 ? api.wikidataSearchPersons(q, 5).catch(() => []) : [],
  ]);
  const items = personItems(res).filter(it => nameMatches(it.title, q));
  for (const it of personItems(res2)) if (nameMatches(it.title, q) && !items.some(i => i.id === it.id)) items.push(it);
  const rich = items.length;
  for (const c of comp) {
    if (items.some(i => i.id === c.id) || !nameMatches(c.suggestion, q)) continue;
    items.push({ title: c.suggestion, meta: 'Suggestion theses.fr', id: c.id, hash: 'p=' + encodeURIComponent(c.id) });
  }
  // fiches theses.fr qui correspondent à une personne connue de Wikidata comme chercheur :
  // signalées et placées en tête parmi les homonymes
  for (const it of items) {
    const w = wd.find(x => x.idref === it.id);
    if (w) { it.known = true; it.meta = [it.meta, w.description, 'Wikidata'].filter(Boolean).join(' · '); }
  }
  items.sort((a, b) => (norm(a.title) === norm(b.title) && b.known ? 1 : 0) - (norm(a.title) === norm(b.title) && a.known ? 1 : 0));
  // personnes absentes de theses.fr (savants anciens, thèses étrangères), trouvées sur Wikidata
  const wdItems = wd.filter(w => !items.some(i => i.id === w.idref) && fuzzyNameMatches([w.label, ...(w.aliases || [])], q)).map(w => ({
    famous: w.sitelinks >= 20,
    title: w.label,
    meta: [w.born || w.died ? `${w.born || '?'}–${w.died || ''}` : '', w.description, 'Wikidata'].filter(Boolean).join(' · '),
    // identifiant Wikidata : la construction passe d'elle-même par theses.fr si la personne y figure
    id: 'wd:' + w.qid,
    hash: 'p=' + encodeURIComponent('wd:' + w.qid),
  }));
  // ordre : savants célèbres (Wikidata), fiches theses.fr détaillées, autres personnes Wikidata,
  // puis simples suggestions theses.fr
  const out = [...wdItems.filter(w => w.famous), ...items.slice(0, rich), ...wdItems.filter(w => !w.famous), ...items.slice(rich)];
  return out.slice(0, Math.max(max, rich + wdItems.length));
}

async function suggestPersons(q, auto = false) {
  const my = ++sugSeq;
  try {
    const res = { totalHits: 0 };
    const items = await personSuggestions(q, 10);
    if (my !== sugSeq) return;
    if (auto) {
      const exact = items.find(it => norm(it.title) === norm(q));
      if (exact) { sugItems = [exact]; return choose(0); }
    }
    showSuggest(items, items.length ? (auto && res.totalHits > items.length ? `${res.totalHits} personnes trouvées : précisez le nom pour affiner.` : '') : 'Aucune personne trouvée sur theses.fr.');
  } catch (err) { if (my === sugSeq) showSuggest([], err.message); }
}
async function suggestLabs(q) {
  const my = ++sugSeq;
  const kind = state.mode, O = ORG[kind];
  showSuggest([], kind === 'etab' ? 'Recherche des établissements…' : 'Recherche des laboratoires…');
  try {
    const labs = await api.searchLabs(q, kind);
    if (my !== sugSeq) return;
    showSuggest(labs.map(l => ({
      title: l.nom,
      meta: [l.idref && !l.sample ? `${l.count} thèses` : `présent dans ${l.count} thèse${l.count > 1 ? 's' : ''} de l'échantillon`, l.ppn ? `IdRef ${l.ppn}` : ''].filter(Boolean).join(' · '),
      hash: l.ppn ? O.hp + '=' + encodeURIComponent(l.ppn) : O.hn + '=' + encodeURIComponent(l.nom),
    })), labs.length ? '' : `Aucun ${O.one} trouvé. Essayez le sigle ou un mot de l'intitulé.`);
  } catch (err) { if (my === sugSeq) showSuggest([], err.message); }
}

els.q.addEventListener('input', () => {
  clearTimeout(sugTimer);
  const q = els.q.value.trim();
  if (q.length < 3) { hideSuggest(); return; }
  sugTimer = setTimeout(() => state.mode === 'person' ? suggestPersons(q) : suggestLabs(q), state.mode === 'person' ? 250 : 650);
});
els.q.addEventListener('keydown', e => {
  if (e.key === 'ArrowDown') { e.preventDefault(); moveSug(1); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); moveSug(-1); }
  else if (e.key === 'Escape') hideSuggest();
});
els.form.addEventListener('submit', e => {
  e.preventDefault();
  if (sugIndex >= 0 && !els.suggest.hidden) return choose(sugIndex);
  const q = els.q.value.trim();
  if (!q) return;
  clearTimeout(sugTimer);
  state.mode === 'person' ? suggestPersons(q, true) : suggestLabs(q);
});
els.suggest.addEventListener('pointerdown', e => e.preventDefault());
els.suggest.addEventListener('click', e => { const li = e.target.closest('[data-i]'); if (li) choose(+li.dataset.i); });
document.addEventListener('click', e => { if (!els.form.contains(e.target)) hideSuggest(); });

els.examples.addEventListener('click', e => {
  const c = e.target.closest('.chip');
  if (!c) return;
  if (state.mode === 'kin') return kinExample(c.dataset.q);
  if (state.mode === 'group') { els.grpIn.value = c.dataset.q.split('|').join('\n'); return els.grpform.requestSubmit(); }
  els.q.value = c.dataset.q;
  state.mode === 'person' ? suggestPersons(c.dataset.q, true) : suggestLabs(c.dataset.q);
});

$('#hl').checked = state.hl;
document.querySelectorAll('.hl-legend').forEach(el => { el.hidden = !state.hl; });
$('#hl').addEventListener('change', e => setHighlight(e.target.checked));
[els.up, els.down, els.wd].forEach(el => el.addEventListener('change', () => {
  if (state.mode === 'person' && state.graphKind === 'person' && state.graph?.rootId) showPerson(state.graph.rootId);
}));

// ---------- onglets ----------
function setMode(mode, resetView = true) {
  state.mode = mode;
  els.tabP.setAttribute('aria-selected', String(mode === 'person'));
  els.tabL.setAttribute('aria-selected', String(mode === 'lab'));
  els.tabE.setAttribute('aria-selected', String(mode === 'etab'));
  els.tabK.setAttribute('aria-selected', String(mode === 'kin'));
  els.tabG.setAttribute('aria-selected', String(mode === 'group'));
  const personLike = mode === 'person' || mode === 'kin' || mode === 'group';
  els.viewPerson.hidden = !personLike;
  els.viewLab.hidden = personLike;
  els.opts.style.display = personLike ? '' : 'none';
  els.limit.hidden = mode === 'kin' || mode === 'group';
  els.form.hidden = mode === 'kin' || mode === 'group';
  els.kinform.hidden = mode !== 'kin';
  els.grpform.hidden = mode !== 'group';
  if (mode !== 'kin' && mode !== 'group') {
    const ph = mode === 'person' ? 'Prénom et nom' : ORG[mode].ph;
    els.q.placeholder = ph;
    $('#q-label').textContent = mode === 'person' ? "Nom d'un docteur ou d'une doctorante" : ph;
  }
  els.examples.innerHTML = 'Essayer : ' + EXAMPLES[mode].map(x => `<button type="button" class="chip" data-q="${esc(x)}">${esc(mode === 'group' ? 'un groupe de 5 chercheurs' : x.replace('|', ' & '))}</button>`).join('');
  if (resetView) {
    hideSuggest();
    els.q.value = '';
    if (mode === 'group') {
      if (state.graphKind !== 'group') { state.graph = null; els.svg.innerHTML = ''; els.toolbar.hidden = true; els.empty.hidden = false; closePanel(); }
      if (state.graphKind !== 'group') els.summary.innerHTML = `<div class="kinbox"><h2>La généalogie d'un groupe</h2><p>Collez une liste de noms (une équipe, un jury, une promotion…) : la page construit l'arbre de chacun, fusionne les lignées communes et indique qui est relié à qui.</p></div>`;
    } else if (mode === 'kin') {
      if (state.graphKind !== 'kin') { state.graph = null; els.svg.innerHTML = ''; els.toolbar.hidden = true; els.empty.hidden = false; closePanel(); }
      els.summary.innerHTML = state.graphKind === 'kin' ? els.summary.innerHTML : `<div class="kinbox"><h2>Deux docteurs sont-ils cousins de thèse ?</h2><p>Indiquez deux personnes : la page remonte leurs lignées de directeurs de thèse et cherche leur plus proche ancêtre académique commun.</p></div>`;
    } else if (mode !== 'person') {
      if (state.labData && (state.labData.lab.kind || 'lab') === mode) renderLab();
      else els.lab.innerHTML = `<div class="empty" style="position:static;min-height:300px"><div><h2>${esc(ORG[mode].title)}</h2><p>${esc(ORG[mode].intro)}</p></div></div>`;
      els.summary.innerHTML = '';
    }
    if (mode === 'person') { state.graphKind = 'person'; if (state.graph && state.graph.rootId) render(true); }
  }
}
els.tabP.onclick = () => { if (state.mode !== 'person') { history.replaceState(null, '', state.graph?.rootId ? '#p=' + encodeURIComponent(state.graph.rootId) : location.pathname); if (state.graphKind === 'kin' || state.graphKind === 'group') { state.graph = null; state.graphKind = 'person'; closePanel(); } setMode('person'); if (!state.graph?.rootId) { els.svg.innerHTML = ''; els.empty.hidden = false; els.toolbar.hidden = true; els.summary.innerHTML = ''; } else summarizePerson(); } };
els.tabL.onclick = () => { if (state.mode !== 'lab') setMode('lab'); };
els.tabE.onclick = () => { if (state.mode !== 'etab') setMode('etab'); };
els.tabK.onclick = () => { if (state.mode !== 'kin') setMode('kin'); };
els.tabG.onclick = () => { if (state.mode !== 'group') setMode('group'); };

// ---------- cousinage ----------
// Petit champ de recherche de personne avec suggestions (réutilisé deux fois).
function personPicker(input, list, onPick) {
  let items = [], idx = -1, timer, seq = 0;
  const hide = () => { list.hidden = true; };
  const show = (its, info) => {
    items = its; idx = -1;
    list.innerHTML = its.map((it, i) => `<li role="option" data-i="${i}" aria-selected="false"><span class="nm">${esc(it.title)}</span><span class="meta">${esc(it.meta)}</span></li>`).join('')
      + (info ? `<li class="info" role="presentation">${esc(info)}</li>` : '');
    list.hidden = !list.innerHTML;
  };
  const pick = i => {
    const it = items[i]; if (!it) return;
    input.value = it.title; input.dataset.id = it.id; input.classList.add('ok'); hide();
    onPick?.(it);
  };
  input.addEventListener('input', () => {
    delete input.dataset.id; input.classList.remove('ok');
    clearTimeout(timer);
    const q = input.value.trim();
    if (q.length < 3) return hide();
    timer = setTimeout(async () => {
      const my = ++seq;
      const its = await personSuggestions(q, 8);
      if (my !== seq) return;
      show(its, its.length ? '' : 'Aucune personne trouvée sur theses.fr.');
    }, 250);
  });
  input.addEventListener('keydown', e => {
    if (list.hidden || !items.length) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      idx = (idx + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      list.querySelectorAll('[role=option]').forEach((li, i) => li.setAttribute('aria-selected', String(i === idx)));
    } else if (e.key === 'Enter' && idx >= 0) { e.preventDefault(); pick(idx); }
    else if (e.key === 'Escape') hide();
  });
  list.addEventListener('pointerdown', e => e.preventDefault());
  list.addEventListener('click', e => { const li = e.target.closest('[data-i]'); if (li) pick(+li.dataset.i); });
  input.addEventListener('blur', () => setTimeout(hide, 150));
  return { set(id, name) { input.value = name; input.dataset.id = id; input.classList.add('ok'); } };
}
const pick1 = personPicker(els.k1, $('#k1s')), pick2 = personPicker(els.k2, $('#k2s'));

// Identifiant d'une personne à partir d'un nom tapé sans choisir de suggestion.
async function resolvePerson(input) {
  if (input.dataset.id) return input.dataset.id;
  const q = input.value.trim();
  if (!q) return null;
  const its = await personSuggestions(q, 8);
  const it = its.find(x => norm(x.title) === norm(q)) || (its.length === 1 ? its[0] : null);
  if (it) { input.value = it.title; input.dataset.id = it.id; input.classList.add('ok'); }
  return it?.id || null;
}
els.kinform.addEventListener('submit', async e => {
  e.preventDefault();
  try {
    const [a, b] = await Promise.all([resolvePerson(els.k1), resolvePerson(els.k2)]);
    if (!a || !b) { status(!a ? 'Choisissez la première personne dans la liste' : 'Choisissez la deuxième personne dans la liste', false, 4000); (!a ? els.k1 : els.k2).focus(); return; }
    const hash = `cousins=${encodeURIComponent(a)},${encodeURIComponent(b)}`;
    if (location.hash.slice(1) === hash) route(); else location.hash = hash;
  } catch (err) { status(err.message, false, 5000); }
});
async function kinExample(pair) {
  const [x, y] = pair.split('|');
  els.k1.value = x; els.k2.value = y;
  delete els.k1.dataset.id; delete els.k2.dataset.id;
  els.kinform.requestSubmit();
}

async function showKin(idA, idB) {
  setMode('kin', false);
  const seq = ++state.seq;
  state.graphKind = 'kin';
  state.selected = null;
  closePanel();
  if (state.list) toggleList(false);
  els.svg.innerHTML = ''; els.toolbar.hidden = true; els.empty.hidden = true;
  els.summary.innerHTML = `<div class="kinbox"><h2>Recherche d'un ancêtre commun…</h2><p>Remontée des deux lignées de directeurs de thèse.</p></div>`;
  const progress = { A: 0, B: 0 };
  const opts = who => ({ up: Infinity, down: 0, wikidata: els.wd.checked, mgp: false,
    onProgress: (msg, g) => { if (seq !== state.seq) return; progress[who] = g.nodes.size; status(`Lignées remontées : ${progress.A + progress.B} personnes`, true); } });
  try {
    const [gA, gB] = await Promise.all([build(idA, opts('A')), build(idB, opts('B'))]);
    if (seq !== state.seq) return;
    // les lignées anciennes se rejoignent souvent dans le Mathematics Genealogy Project
    if (els.wd.checked) {
      status('Mathematics Genealogy Project : prolongement des deux lignées (jusqu\'à une minute ou deux)…', true);
      for (const g of [gA, gB]) {
        await enrichWithMgp(g, -Infinity, (n, done) => { if (seq === state.seq) status(`Mathematics Genealogy Project : lignée de ${n.name}, ${done} fiche${done > 1 ? 's' : ''} lue${done > 1 ? 's' : ''}…`, true); });
        if (seq !== state.seq) return;
      }
    }
    const A = gA.nodes.get(gA.rootId), B = gB.nodes.get(gB.rootId);
    pick1.set(A.id, A.name); pick2.set(B.id, B.name);
    document.title = `${A.name} & ${B.name} · Généalogie de thèse`;
    status('');
    const k = findKinship(gA, gB);
    if (!k) {
      const oldest = g => [...g.nodes.values()].sort((a, b) => a.gen - b.gen)[0];
      const oa = oldest(gA), ob = oldest(gB);
      state.graph = null;
      els.empty.hidden = false;
      els.empty.innerHTML = `<div><h2>Aucun ancêtre commun trouvé</h2><p>Les lignées connues de ${esc(A.name)} (jusqu'à ${esc(oa.name)}) et de ${esc(B.name)} (jusqu'à ${esc(ob.name)}) ne se rejoignent pas dans theses.fr${els.wd.checked ? ' ni dans les autres sources' : ''}. Elles se croisent peut-être plus haut, dans des thèses non recensées.</p></div>`;
      els.summary.innerHTML = `<div class="kinbox"><h2>${esc(A.name)} et ${esc(B.name)}</h2><p>Pas de lien de thèse trouvé.</p></div>`;
      return;
    }
    state.graph = k.graph;
    render(true);
    const L = kinshipLabel(k.d1, k.d2);
    let head;
    if (L.direct && Math.max(k.d1, k.d2) === 1) head = L.direct === 'A' ? `${A.name} a dirigé la thèse ${de(B.name)}` : `${B.name} a dirigé la thèse ${de(A.name)}`;
    else if (L.direct === 'A') head = `${A.name} est ${/^[aeiou]/i.test(L.short) ? "l'" : 'le '}${L.short} ${de(B.name)}`;
    else if (L.direct === 'B') head = `${B.name} est ${/^[aeiou]/i.test(L.short) ? "l'" : 'le '}${L.short} ${de(A.name)}`;
    else head = `${A.name} et ${B.name} sont ${L.short}`;
    const ca = k.ancestors.filter(n => n.id !== A.id && n.id !== B.id);
    const caTxt = ca.length ? ca.map(n => `<b>${esc(n.name)}</b>${n.thesis?.year ? ` (thèse ${n.thesis.year})` : n.born ? ` (${n.born}–${n.died || ''})` : ''}`).join(' et ') : '';
    els.summary.innerHTML = `<div class="kinbox"><h2>${esc(head)}</h2>
<p>${L.direct ? `${esc(L.direct === 'A' ? B.name : A.name)} descend ${esc(de(L.direct === 'A' ? A.name : B.name))} en ${Math.max(k.d1, k.d2)} génération${Math.max(k.d1, k.d2) > 1 ? 's' : ''} de thèse.`
  : `Ancêtre${ca.length > 1 ? 's' : ''} commun${ca.length > 1 ? 's' : ''} le${ca.length > 1 ? 's' : ''} plus proche${ca.length > 1 ? 's' : ''} : ${caTxt}. ${esc(A.name)} en descend en ${k.d1} génération${k.d1 > 1 ? 's' : ''}, ${esc(B.name)} en ${k.d2} génération${k.d2 > 1 ? 's' : ''}.`}${L.note ? ' ' + esc(L.note) : ''}</p></div>`;
  } catch (err) {
    if (seq !== state.seq) return;
    status('');
    els.empty.hidden = false;
    els.empty.innerHTML = `<div><h2>Impossible de comparer ces deux personnes</h2><p class="error">${esc(err.message || 'Erreur inconnue')}</p></div>`;
    els.summary.innerHTML = '';
  }
}

// ---------- généalogie d'un groupe ----------
const isPpnText = s => /^\d{8}[\dX]$/i.test(s.trim());
const groupPicked = new Map(); // nom normalisé -> identifiant choisi dans les suggestions

// Autocomplétion ligne par ligne dans la liste du groupe
{
  const ta = els.grpIn, list = $('#grp-s');
  let items = [], idx = -1, timer, seq = 0;
  const lineAt = () => {
    const v = ta.value, pos = ta.selectionStart;
    const start = v.lastIndexOf('\n', pos - 1) + 1;
    let end = v.indexOf('\n', pos); if (end < 0) end = v.length;
    return { start, end, text: v.slice(start, end) };
  };
  const hide = () => { list.hidden = true; items = []; idx = -1; };
  const show = (its) => {
    items = its; idx = its.length ? 0 : -1;
    list.innerHTML = its.map((it, i) => `<li role="option" data-i="${i}" aria-selected="${i === 0}"><span class="nm">${esc(it.title)}</span><span class="meta">${esc(it.meta)}</span></li>`).join('');
    list.hidden = !its.length;
    // la liste s'affiche juste sous la ligne en cours
    const lines = ta.value.slice(0, ta.selectionStart).split('\n').length;
    const lh = parseFloat(getComputedStyle(ta).lineHeight) || 24;
    list.style.top = Math.min(ta.clientHeight, 12 + lines * lh - ta.scrollTop) + 8 + 'px';
  };
  const pick = i => {
    const it = items[i]; if (!it) return;
    const { start, end } = lineAt();
    const v = ta.value;
    const after = v.slice(end);
    const insert = it.title + (after.startsWith('\n') ? '' : '\n');
    ta.value = v.slice(0, start) + insert + after;
    const caret = start + insert.length + (after.startsWith('\n') ? 1 : 0);
    ta.setSelectionRange(caret, caret);
    groupPicked.set(norm(it.title), it.id);
    hide();
    ta.focus();
  };
  ta.addEventListener('input', () => {
    clearTimeout(timer);
    const q = lineAt().text.trim();
    if (q.length < 3 || isPpnText(q) || groupPicked.has(norm(q))) return hide();
    timer = setTimeout(async () => {
      const my = ++seq;
      const its = await personSuggestions(q, 8);
      if (my !== seq || lineAt().text.trim() !== q) return;
      show(its);
    }, 250);
  });
  ta.addEventListener('keydown', e => {
    if (list.hidden || !items.length) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      idx = (idx + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      list.querySelectorAll('[role=option]').forEach((li, i) => li.setAttribute('aria-selected', String(i === idx)));
      list.querySelector(`[data-i="${idx}"]`)?.scrollIntoView({ block: 'nearest' });
    } else if ((e.key === 'Enter' || e.key === 'Tab') && idx >= 0) { e.preventDefault(); pick(idx); }
    else if (e.key === 'Escape') hide();
  });
  list.addEventListener('pointerdown', e => e.preventDefault());
  list.addEventListener('click', e => { const li = e.target.closest('[data-i]'); if (li) pick(+li.dataset.i); });
  ta.addEventListener('blur', () => setTimeout(hide, 150));
  ta.addEventListener('click', hide);
}
els.grpform.addEventListener('submit', async e => {
  e.preventDefault();
  const names = [...new Set(els.grpIn.value.split(/[\n;,]+/).map(x => x.trim()).filter(Boolean))].slice(0, 40);
  if (names.length < 2) { status('Indiquez au moins deux personnes, une par ligne', false, 4000); return; }
  status(`Recherche des ${names.length} personnes…`, true);
  const notes = [];
  const ids = [];
  state.groupAlts = [];
  await Promise.all(names.map(async (name, i) => {
    if (isPpnText(name)) { ids[i] = name.trim().toUpperCase(); return; }
    if (groupPicked.has(norm(name))) { ids[i] = groupPicked.get(norm(name)); return; }
    try {
      const its = await personSuggestions(name, 8);
      const exacts = its.filter(x => norm(x.title) === norm(name));
      const it = exacts.find(x => x.known || x.id.startsWith('wd:')) || exacts[0] || its[0];
      if (!it) { notes.push(`« ${name} » introuvable sur theses.fr ni sur Wikidata`); return; }
      if (!exacts.length) notes.push(`« ${name} » → ${it.title} (correspondance approchée)`);
      if (exacts.length > 1) state.groupAlts.push({ name, chosen: it.id, options: exacts.map(x => ({ id: x.id, title: x.title, meta: x.meta })) });
      ids[i] = it.id;
    } catch (err) { notes.push(`« ${name} » : ${err.message}`); }
  }));
  status('');
  state.groupNotes = notes;
  const list = ids.filter(Boolean);
  if (list.length < 2) { els.summary.innerHTML = `<div class="kinbox"><h2>Pas assez de personnes trouvées</h2><ul>${notes.map(x => `<li>${esc(x)}</li>`).join('')}</ul></div>`; return; }
  const hash = 'groupe=' + list.map(encodeURIComponent).join(',');
  if (location.hash.slice(1) === hash) route(); else location.hash = hash;
});

async function showGroup(ids) {
  setMode('group', false);
  const seq = ++state.seq;
  state.graphKind = 'group';
  state.selected = null;
  closePanel();
  if (state.list) toggleList(false);
  els.svg.innerHTML = ''; els.toolbar.hidden = true; els.empty.hidden = true;
  els.summary.innerHTML = `<div class="kinbox"><h2>Construction de ${ids.length} arbres…</h2><p>Chaque lignée est remontée aussi loin que possible.</p></div>`;
  const notes = state.groupNotes || [];
  state.groupNotes = null;
  const graphs = [];
  let done = 0;
  const queue = [...ids];
  const worker = async () => {
    while (queue.length) {
      const id = queue.shift();
      try { graphs.push(await build(id, { up: Infinity, down: 0, wikidata: els.wd.checked, mgp: false })); }
      catch (err) { notes.push(`${id} : ${err.message}`); }
      done++;
      if (seq === state.seq) status(`Arbres construits : ${done} / ${ids.length}`, true);
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  if (seq !== state.seq) return;
  status('');
  if (!graphs.length) {
    els.empty.hidden = false;
    els.empty.innerHTML = `<div><h2>Impossible de construire les arbres</h2><p class="error">${esc(notes.join(' · '))}</p></div>`;
    els.summary.innerHTML = '';
    return;
  }
  // les lignées anciennes se rejoignent souvent dans le Mathematics Genealogy Project
  if (els.wd.checked) {
    for (const g of graphs) {
      await enrichWithMgp(g, -Infinity, (n, done) => { if (seq === state.seq) status(`Mathematics Genealogy Project : lignée de ${n.name}, ${done} fiche${done > 1 ? 's' : ''} lue${done > 1 ? 's' : ''}…`, true); });
      if (seq !== state.seq) return;
    }
    status('');
  }
  // ordre de la liste d'origine
  graphs.sort((a, b) => ids.indexOf(a.rootId) - ids.indexOf(b.rootId));
  const res = mergeGroup(graphs);
  state.graph = res.graph;
  state.groupRes = res;
  if (!els.grpIn.value.trim()) els.grpIn.value = res.members.map(m => res.graph.nodes.get(m)?.name).join('\n');
  document.title = `Groupe de ${res.members.length} · Généalogie de thèse`;
  render(true);
  renderGroupSummary(notes);
}

function renderGroupSummary(notes = []) {
  const { graph: g, members, relations, components } = state.groupRes;
  const nm = id => g.nodes.get(id)?.name || id;
  const who = id => `<button type="button" class="who" data-go="${esc(id)}">${esc(nm(id))}</button>`;
  const linked = components.filter(c => c.length > 1), alone = components.filter(c => c.length === 1).flat();
  const head = !linked.length ? `Aucun lien de thèse entre ces ${members.length} personnes`
    : linked.length === 1 && !alone.length ? `Les ${members.length} personnes sont toutes reliées`
    : `${linked.reduce((s, c) => s + c.length, 0)} personnes sur ${members.length} sont reliées`;
  const sentence = r => {
    const L = kinshipLabel(r.d1, r.d2);
    const art = /^[aeiouâéè]/i.test(L.short) ? "l'" : 'le ';
    const dist = Math.max(r.d1, r.d2);
    const deWho = id => (/^[aeiouyhâàéèêîïôöü]/i.test(nm(id)) ? "d'" : 'de ') + who(id);
    const rel = L.direct && dist === 1 ? `${who(L.direct === 'A' ? r.a : r.b)} a dirigé la thèse ${deWho(L.direct === 'A' ? r.b : r.a)}`
      : L.direct === 'A' ? `${who(r.a)} est ${art}${esc(L.short)} ${deWho(r.b)}`
      : L.direct === 'B' ? `${who(r.b)} est ${art}${esc(L.short)} ${deWho(r.a)}`
      : `${who(r.a)} et ${who(r.b)} : ${esc(L.short)}`;
    const cas = L.direct ? '' : ` — ancêtre commun : ${r.ancestors.slice(0, 2).map(who).join(' et ')}`;
    return `<li>${rel}${cas}</li>`;
  };
  const shown = relations.slice(0, 12), more = relations.slice(12);
  els.summary.innerHTML = `<div class="kinbox"><h2>${esc(head)}</h2>
${linked.length ? linked.map((c, i) => `<p>${linked.length > 1 ? `Famille ${i + 1} : ` : 'Reliés : '}${c.map(who).join(', ')}</p>`).join('') : ''}
${alone.length && linked.length ? `<p>Sans lien connu avec le reste du groupe : ${alone.map(who).join(', ')}</p>` : ''}
${relations.length ? `<ul>${shown.map(sentence).join('')}</ul>${more.length ? `<details><summary>Voir les ${more.length} autres liens</summary><ul>${more.map(sentence).join('')}</ul></details>` : ''}` : ''}
${notes.length ? `<p>${notes.map(esc).join(' · ')}</p>` : ''}
${homonymsHtml(members)}
</div>`;
}
function homonymsHtml(members) {
  const alts = (state.groupAlts || []).filter(a => members.includes(a.chosen) || state.groupRes?.graph.nodes.has(a.chosen));
  if (!alts.length) return '';
  return `<div class="homonyms"><p><b>Homonymes :</b> vérifiez que la bonne personne a été retenue.</p><ul>${alts.map(a => `<li>« ${esc(a.name)} » : ${a.options.map(o =>
    o.id === a.chosen ? `<b>${esc(o.meta || o.title)}</b> (retenu)` : `<button type="button" class="who" data-swap="${esc(a.chosen)}|${esc(o.id)}">${esc(o.meta || o.title)}</button>`).join(' · ')}</li>`).join('')}</ul></div>`;
}
els.summary.addEventListener('click', e => {
  const sw = e.target.closest('[data-swap]');
  if (sw) {
    const [from, to] = sw.dataset.swap.split('|');
    const h = new URLSearchParams(location.hash.slice(1));
    const list = (h.get('groupe') || '').split(',').map(x => (x === from ? to : x));
    for (const a of state.groupAlts) if (a.chosen === from) a.chosen = to;
    location.hash = 'groupe=' + list.map(encodeURIComponent).join(',');
    return;
  }
  const b = e.target.closest('[data-go]');
  if (!b || !state.graph?.nodes.has(b.dataset.go)) return;
  select(b.dataset.go); centerOn(b.dataset.go);
  els.canvas.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
});

// ---------- routage par l'ancre de l'URL ----------
function route() {
  const h = new URLSearchParams(location.hash.slice(1));
  if (h.get('p')) return showPerson(h.get('p'));
  if (h.get('groupe')) return showGroup(h.get('groupe').split(',').filter(Boolean));
  if (h.get('cousins')) { const [a, b] = h.get('cousins').split(','); if (a && b) return showKin(a, b); }
  if (h.get('labo')) return showLab({ ppn: h.get('labo') });
  if (h.get('labon')) return showLab({ nom: h.get('labon') });
  if (h.get('etab')) return showLab({ ppn: h.get('etab'), kind: 'etab' });
  if (h.get('etabn')) return showLab({ nom: h.get('etabn'), kind: 'etab' });
  setMode(state.mode);
}
window.addEventListener('hashchange', route);
document.fonts?.ready.then(() => { if (state.graph) render(false); });
setMode('person');
route();
}
