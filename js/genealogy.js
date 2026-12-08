// Construction de l'arbre généalogique académique d'une personne.
// Parents = directeurs / directrices de thèse ; enfants = doctorants.
import * as api from './api.js?v=50';


const ROLE_AUTEUR = 'auteur';
const ROLE_DIR = 'directeur de thèse';

export function thesisInfo(t) {
  if (!t) return null;
  const date = t.date_soutenance || t.dateSoutenance || t.date_inscription || t.datePremiereInscriptionDoctorat;
  const tid = t.id || t.nnt || t.numSujet;
  return {
    id: tid,
    titre: t.titre || t.titrePrincipal || '',
    date,
    year: api.yearOf(date),
    discipline: t.discipline || '',
    etab: t.etablissement_soutenance?.nom || t.etabSoutenanceN || t.etabSoutenance?.nom || '',
    status: t.status || '',
    enCours: /cours/i.test(t.status || ''),
    directeurs: (t.directeurs || []).map(d => ({ id: d.id || d.ppn, nom: d.nom, prenom: d.prenom })),
    // doctorants sans IdRef (thèses en cours) : identifiés par leur thèse
    auteurs: (t.auteurs || []).map((d, i) => ({ id: d.id || d.ppn || (tid ? `these:${tid}${i ? '~' + i : ''}` : null), nom: d.nom, prenom: d.prenom })),
    partenaires: t.partenairesDeRecherche || t.partenairesRecherche || [],
  };
}

// Thèse « principale » d'une personne : la plus ancienne soutenue, sinon la plus récente.
function mainThesis(list) {
  if (!list.length) return null;
  const sout = list.filter(t => !t.enCours).sort((a, b) => (a.year || 9999) - (b.year || 9999));
  return sout[0] || list[0];
}

export class Graph {
  constructor() {
    this.nodes = new Map();
    this.edges = new Map();
    this.rootId = null;
    this.aliases = new Map(); // idref -> id de nœud (fusion Wikidata / theses.fr)
  }
  upsert(id, data) {
    const cur = this.nodes.get(id);
    if (cur) {
      for (const [k, v] of Object.entries(data)) {
        if (k === 'gen') continue;
        if (v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && !v.length)) cur[k] = v;
      }
      return cur;
    }
    const n = { id, gen: 0, ...data };
    this.nodes.set(id, n);
    if (n.hasIdref) this.aliases.set(id, id);
    return n;
  }
  setGen(id, gen) {
    const n = this.nodes.get(id);
    if (n && (n.gen === undefined || n._genSet !== true)) { n.gen = gen; n._genSet = true; }
  }
  link(from, to, kind = 'theses', meta = null) {
    if (from === to) return;
    const key = from + '>' + to;
    if (!this.edges.has(key)) this.edges.set(key, meta ? { from, to, kind, meta } : { from, to, kind });
  }
  advisorsOf(id) { return [...this.edges.values()].filter(e => e.to === id).map(e => e.from); }
  studentsOf(id) { return [...this.edges.values()].filter(e => e.from === id).map(e => e.to); }
}

export function nodeFromPerson(p) {
  const aut = (p.theses?.[ROLE_AUTEUR] || []).map(thesisInfo);
  const dir = p.theses?.[ROLE_DIR] || [];
  return {
    id: p.id,
    nom: p.nom, prenom: p.prenom,
    name: api.fullName(p),
    hasIdref: !!p.has_idref,
    source: 'theses',
    theses: aut,
    thesis: mainThesis(aut),
    nbDoctorants: dir.length,
    directed: dir.map(thesisInfo),
    loaded: true,
  };
}

function nodeFromRef(ref, extra = {}) {
  return {
    id: ref.id, nom: ref.nom, prenom: ref.prenom,
    name: api.fullName(ref) || ref.name || '', source: 'theses', loaded: false, ...extra,
  };
}

// Charge une personne et l'intègre au graphe (fusionne si déjà présente).
export async function loadPerson(g, id) {
  const p = await api.getPerson(id);
  if (!p) { const n = g.nodes.get(id); if (n) n.loaded = true; return null; }
  return g.upsert(p.id, nodeFromPerson(p));
}

// ---- Encadrants ajoutés à la main (gardés dans ce navigateur)
const MANUAL_KEY = 'tg-encadrants-v1';
function readManual() {
  try { return JSON.parse(localStorage.getItem(MANUAL_KEY) || '{}'); } catch { return {}; }
}
export function manualAdvisors(studentId) { return readManual()[studentId] || []; }
export function setManualAdvisor(studentId, adv, remove = false) {
  const all = readManual();
  const list = (all[studentId] || []).filter(a => a.id !== adv.id);
  if (!remove) list.push({ id: adv.id, nom: adv.nom || '', prenom: adv.prenom || '', name: adv.name || '' });
  if (list.length) all[studentId] = list; else delete all[studentId];
  try { localStorage.setItem(MANUAL_KEY, JSON.stringify(all)); } catch { /* stockage indisponible */ }
}

const isPpnId = id => /^\d{8}[\dX]$/i.test(id);
const normName = s => (s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z]+/g, ' ').trim();

// Remonte les encadrants génération par génération à partir de `frontier`.
// Parents retenus : directeurs et co-directeurs (theses.fr), encadrants déclarés sur Wikidata,
// encadrants ajoutés à la main. Les nœuds sans aucun parent sont ajoutés à `roots`.
async function ascend(g, frontier, up, { report, roots = [] } = {}) {
  for (let step = 1; step <= up && frontier.length; step++) {
    const next = [];
    await Promise.all(frontier.map(id => {
      const n = g.nodes.get(id);
      return n.source === 'theses' && !n.loaded ? loadPerson(g, id).catch(() => null) : null;
    }));
    const found = await Promise.all(frontier.map(id => parentsOf(g, id)));
    frontier.forEach((id, i) => {
      const n = g.nodes.get(id);
      const parents = found[i];
      if (n.source === 'theses') n.upExpanded = true;
      if (!parents.length) { roots.push(id); return; }
      for (const p of parents) {
        const fresh = !g.nodes.has(p.id);
        g.upsert(p.id, p.data);
        if (fresh) { g.setGen(p.id, n.gen - 1); next.push(p.id); }
        g.link(p.id, id, p.kind, p.meta);
      }
    });
    await Promise.all(next.filter(id => g.nodes.get(id).source === 'theses' && !g.nodes.get(id).loaded).map(id => loadPerson(g, id).catch(() => null)));
    report?.(`Ancêtres : ${g.nodes.size} personnes`);
    frontier = next;
  }
  return roots;
}

// Encadrants d'un nœud : theses.fr (directeurs et co-directeurs), archives citées,
// ajouts à la main, puis, si rien n'est connu, le Sudoc (thèses antérieures à 1985).
async function parentsOf(g, id) {
  const n = g.nodes.get(id);
  const parents = [];
  const has = (pid, name) => parents.some(p => p.id === pid || (name && normName(p.name) === normName(name)));
  for (const t of n.theses || []) {
    for (const d of t.directeurs) {
      const r = d.id ? d : await resolveRef(d);
      if (r && !has(r.id, api.fullName(r))) parents.push({ id: r.id, name: api.fullName(r), data: r.byName ? { ...nodeFromRef(r), loaded: true } : nodeFromRef(r), kind: 'theses' });
    }
  }
  for (const a of await archiveLinks(id, 'eleve')) {
    if (has(a.encadrant, a.encadrantNom)) continue;
    parents.push({ id: a.encadrant, name: a.encadrantNom, data: refData(a.encadrant, a.encadrantNom), kind: 'archives', meta: a });
  }
  for (const m of manualAdvisors(id)) {
    if (has(m.id)) continue;
    const data = m.id.startsWith('wd:') ? { name: m.name, source: 'wikidata', wikidata: m.id.slice(3), loaded: true } : nodeFromRef(m);
    parents.push({ id: m.id, name: m.name || api.fullName(m), data, kind: 'manual' });
  }
  // Sudoc : seulement pour les personnes venues des sources françaises (une personne arrivée
  // par Wikidata, souvent un savant étranger, a des centaines de notices sans rapport)
  const viaWikidataOnly = n.wikidata && !(n.theses || []).length && !(n.directed || []).length;
  if (isPpnId(id) && !n.sudocUp && !viaWikidataOnly && !parents.some(p => p.kind === 'theses')) {
    n.sudocUp = true;
    const theses = await api.sudocOwnTheses(id).catch(() => []);
    const main = theses.find(t => t.directeurs.length) || theses[0];
    if (main && (!n.thesis || n.thesis.external)) n.thesis = sudocThesis(main);
    if (theses.length && !(n.theses || []).length) n.sudocTheses = theses.map(sudocThesis);
    for (const t of theses) {
      for (const d of t.directeurs) {
        const name = `${d.prenom} ${d.nom}`.trim();
        const pid = d.ppn && isPpnId(d.ppn) ? d.ppn : (await api.resolvePersonByName(d.prenom, d.nom).catch(() => null))?.id || 'sudoc:' + normName(name).replace(/ /g, '-');
        if (pid === id || has(pid, name)) continue;
        parents.push({ id: pid, name, data: { ...nodeFromRef({ id: pid, nom: d.nom, prenom: d.prenom }), hasIdref: isPpnId(pid), ...(isPpnId(pid) ? {} : { source: 'sudoc', loaded: true }) }, kind: 'sudoc', meta: { sudoc: t.ppn } });
      }
    }
  }
  return parents;
}

// Directeur cité sans identifiant (souvent : nom écrit sans accent ni tiret) :
// rattaché à sa fiche IdRef quand une seule personne porte ce nom, sinon gardé sous son nom.
async function resolveRef(d) {
  if (!d.nom) return null;
  const r = await api.resolvePersonByName(d.prenom, d.nom).catch(() => null);
  if (r) return { id: r.id, nom: r.nom, prenom: r.prenom };
  return { id: 'nom:' + normName(`${d.prenom || ''} ${d.nom}`).replace(/ /g, '-'), nom: d.nom, prenom: d.prenom, byName: true };
}

const sudocThesis = t => ({
  id: null, sudoc: t.ppn, titre: t.titre, year: t.year, date: t.year ? String(t.year) : '',
  etab: t.etab, discipline: t.discipline, type: t.type, directeurs: [], auteurs: [], external: 'Sudoc',
});
function refData(id, name) {
  if (id.startsWith('wd:')) return { name, source: 'wikidata', wikidata: id.slice(3), loaded: true };
  const [prenom, ...rest] = name.split(' ');
  return { ...nodeFromRef({ id, nom: rest.join(' '), prenom }), name, hasIdref: isPpnId(id) };
}
// Liens relevés dans les archives (data/archives.json) où `id` est l'élève ou l'encadrant.
async function archiveLinks(id, side) {
  const a = await api.archives();
  return (a.liens || []).filter(l => l[side] === id).map(l => ({ ...l, src: a.sources?.[l.source] || null }));
}

// Encadrants déclarés sur Wikidata pour les nœuds `ids` (requêtes groupées).
// Retourne les nouveaux parents ajoutés au graphe.
async function addWikidataAdvisors(g, ids) {
  const todo = ids.filter(id => isPpnId(id) && !g.nodes.get(id)?.wdChecked);
  if (!todo.length) return [];
  const wd = await api.wikidataAdvisorsByIdref(todo).catch(() => new Map());
  const added = [];
  for (const id of todo) {
    const n = g.nodes.get(id);
    n.wdChecked = true;
    const w = wd.get(id);
    if (!w) continue;
    if (!n.wikidata) { n.wikidata = w.qid; n.wdMatch = 'idref'; }
    if (w.mgp && !n.mgp) n.mgp = w.mgp;
    const known = g.advisorsOf(id);
    const names = new Set(known.map(a => normName(g.nodes.get(a)?.name)));
    for (const a of w.advisors) {
      const pid = a.idref && isPpnId(a.idref) ? a.idref : 'wd:' + a.qid;
      if (known.includes(pid) || names.has(normName(a.label))) continue;
      const fresh = !g.nodes.has(pid);
      g.upsert(pid, pid.startsWith('wd:')
        ? { name: a.label, source: 'wikidata', wikidata: a.qid, wdMatch: 'wikidata', loaded: true }
        : { name: a.label, source: 'theses', wikidata: a.qid, loaded: false });
      if (fresh) { g.setGen(pid, n.gen - 1); added.push(pid); }
      g.link(pid, id, 'wikidata');
    }
  }
  return added;
}

// Complète l'ascendance de `startIds` (déjà remontée sur theses.fr) avec Wikidata :
// encadrants supplémentaires (par lots), dont on remonte ensuite la lignée,
// puis lignées anciennes au-delà de theses.fr. `limitGen` : génération la plus haute autorisée.
async function completeWithWikidata(g, startIds, limitGen = -Infinity, report, { mgp = true } = {}) {
  let ids = startIds;
  for (let round = 0; round < 4 && ids.length; round++) {
    report?.('Recherche de co-encadrants sur Wikidata…');
    const added = (await addWikidataAdvisors(g, ids)).filter(id => g.nodes.get(id).gen >= limitGen);
    const fresh = [];
    for (const id of added) {
      const n = g.nodes.get(id);
      if (n.source !== 'theses') continue;
      await loadPerson(g, id).catch(() => null);
      const before = new Set(g.nodes.keys());
      await ascend(g, [id], n.gen - limitGen, { report });
      fresh.push(id, ...[...g.nodes.keys()].filter(k => !before.has(k)));
    }
    ids = fresh.filter(id => g.nodes.get(id).source === 'theses');
  }
  report?.('Lignées anciennes sur Wikidata…');
  const roots = [...g.nodes.values()].filter(n => n.gen > limitGen && !g.advisorsOf(n.id).length && !n.wdDone);
  await Promise.all(roots.map(n => { n.wdDone = true; return extendWithWikidata(g, n.id, n.gen - limitGen).catch(() => null); }));
  // thèses soutenues à l'étranger : DataCite et Mathematics Genealogy Project
  report?.('Thèses étrangères (DataCite, Mathematics Genealogy Project)…');
  await extendExternal(g, limitGen, { mgp });
}

// Mathematics Genealogy Project en arrière-plan (réponses parfois longues : jusqu'à une minute).
// À appeler après l'affichage de l'arbre ; retourne le nombre de personnes ajoutées.
export async function enrichWithMgp(g, limitGen = -Infinity, onProgress) {
  const before = g.nodes.size;
  for (let round = 0; round < 3; round++) {
    const roots = [...g.nodes.values()].filter(n => n.mgp && !n.mgpDone && n.gen > limitGen && !g.advisorsOf(n.id).length);
    if (!roots.length) break;
    for (const n of roots) await extendWithMgp(g, n.id, n.gen - limitGen, done => onProgress?.(n, done)).catch(() => null);
  }
  dedupeGraph(g);
  return g.nodes.size - before;
}

// ---- Sources pour les thèses étrangères
const nameKey = (family, given) => normName(`${given} ${family}`);
function findByName(g, family, given) {
  const k = nameKey(family, given);
  for (const n of g.nodes.values()) if (normName(n.name) === k) return n.id;
  return null;
}
// Première année d'activité connue (pour vérifier qu'une thèse trouvée par le nom est plausible)
function firstKnownYear(n) {
  const ys = [...(n.directed || []), ...(n.theses || [])].map(t => t.year).filter(Boolean);
  return ys.length ? Math.min(...ys) : null;
}

// DataCite : thèse à DOI de la personne, retrouvée par son nom, avec ses encadrants déclarés.
// Retenue seulement si une seule thèse (ou des versions d'une même thèse) correspond
// et si son année est compatible avec ce que l'on sait déjà de la personne.
async function extendWithDataCite(g, id) {
  const n = g.nodes.get(id);
  if (!n || n.dcDone || !n.nom || !n.prenom) return [];
  n.dcDone = true;
  let found = await api.dataciteDissertations(n.nom, n.prenom).catch(() => []);
  const limit = firstKnownYear(n);
  if (limit) found = found.filter(d => !d.year || d.year <= limit + 1);
  const theses = new Map();
  for (const d of found) {
    const k = normName(d.titre) || d.doi;
    if (!theses.has(k)) theses.set(k, d);
  }
  if (theses.size !== 1) return [];
  const d = [...theses.values()][0];
  if (!n.thesis || n.source !== 'theses' || !(n.theses || []).length) {
    n.thesis = { id: null, doi: d.doi, titre: d.titre, year: d.year, date: d.year ? String(d.year) : '', etab: d.publisher, discipline: '', directeurs: [], auteurs: [], external: 'DataCite' };
  }
  n.extThesis = d;
  if (d.orcid && !n.orcid) n.orcid = d.orcid;
  const added = [];
  for (const sup of d.supervisors) {
    const pid = findByName(g, sup.family, sup.given) || (sup.orcid ? 'orcid:' + sup.orcid : 'dc:' + nameKey(sup.family, sup.given));
    const fresh = !g.nodes.has(pid);
    if (fresh) {
      g.upsert(pid, { name: `${sup.given} ${sup.family}`.trim(), nom: sup.family, prenom: sup.given, orcid: sup.orcid, source: 'datacite', loaded: true });
      g.setGen(pid, n.gen - 1);
      added.push(pid);
    }
    g.link(pid, id, 'datacite');
  }
  return added;
}

// Mathematics Genealogy Project : toute l'ascendance d'une personne dont l'identifiant MGP est connu.
async function extendWithMgp(g, id, maxDepth = Infinity, onProgress) {
  const n = g.nodes.get(id);
  if (!n?.mgp || n.mgpDone) return [];
  n.mgpDone = true;
  const recs = await api.mgpAncestors(n.mgp, { onProgress }).catch(() => null);
  if (!recs) return [];
  const rec = k => recs[k] || recs[String(k)];
  const idOf = new Map([[String(n.mgp), id]]);
  for (const m of g.nodes.values()) if (m.mgp) idOf.set(String(m.mgp), m.id);
  const added = [];
  let frontier = [String(n.mgp)];
  const depth = new Map([[String(n.mgp), 0]]);
  while (frontier.length) {
    const next = [];
    for (const k of frontier) {
      const r = rec(k);
      const sid = idOf.get(k);
      if (!r || depth.get(k) >= maxDepth) continue;
      const s = g.nodes.get(sid);
      if (s && !s.thesis && r.year) s.thesis = { titre: '', year: r.year, date: String(r.year), etab: r.institution || '', directeurs: [], auteurs: [], external: 'MGP' };
      for (const a of r.advisors || []) {
        const ak = String(a);
        const ar = rec(ak);
        if (!idOf.has(ak)) {
          const byName = ar && findByName(g, ar.name, '');
          idOf.set(ak, byName || 'mgp:' + ak);
        }
        const aid = idOf.get(ak);
        if (!g.nodes.has(aid)) {
          g.upsert(aid, { name: ar?.name || 'MGP ' + ak, mgp: ak, source: 'mgp', loaded: true,
            thesis: ar?.year ? { titre: '', year: ar.year, date: String(ar.year), etab: ar.institution || '', directeurs: [], auteurs: [], external: 'MGP' } : null });
          g.setGen(aid, (s?.gen ?? 0) - 1);
          added.push(aid);
        } else if (!g.nodes.get(aid).mgp) g.nodes.get(aid).mgp = ak;
        g.link(aid, sid, 'mgp');
        if (!depth.has(ak)) { depth.set(ak, depth.get(k) + 1); next.push(ak); }
      }
    }
    frontier = next;
  }
  return added;
}

// Pour chaque personne sans encadrant connu : MGP (si identifiant connu), puis DataCite,
// puis Wikidata pour les encadrants nouvellement trouvés ; quelques tours au plus.
async function extendExternal(g, limitGen = -Infinity, { mgp = true } = {}) {
  for (let round = 0; round < 4; round++) {
    const roots = [...g.nodes.values()].filter(n => n.gen > limitGen && !g.advisorsOf(n.id).length);
    if (!roots.length) break;
    const added = [];
    await Promise.all(roots.map(async n => {
      if (mgp) added.push(...await extendWithMgp(g, n.id, n.gen - limitGen).catch(() => []));
      if (!g.advisorsOf(n.id).length) added.push(...await extendWithDataCite(g, n.id).catch(() => []));
      if (!g.advisorsOf(n.id).length && !n.wdDone && n.source !== 'theses') {
        n.wdDone = true;
        await extendWithWikidata(g, n.id, n.gen - limitGen).catch(() => null);
      }
    }));
    if (!added.length) break;
  }
}

/**
 * Construit l'arbre autour de `rootId`.
 * opts : up (générations d'ancêtres), down (générations de doctorants), wikidata (bool),
 *        onProgress(message, graph) appelé régulièrement pour un rendu progressif.
 */
export async function build(rootId, { up = Infinity, down = Infinity, wikidata = true, mgp = true, onProgress, viaWikidata = false } = {}) {
  const g = new Graph();
  // personne absente de theses.fr, trouvée sur Wikidata (savant ancien, thèse étrangère…)
  if (rootId.startsWith('wd:')) {
    const [info] = await api.wikidataEntities([rootId.slice(3)]);
    if (!info) throw new api.ApiError('Personne introuvable sur Wikidata.', 'notfound');
    if (info.idref && /^\d{8}[\dX]$/i.test(info.idref)) {
      // elle a aussi une fiche IdRef : on passe par theses.fr, plus complet
      try { return await build(info.idref, { up, down, wikidata, mgp, onProgress, viaWikidata: true }); } catch { /* on continue avec Wikidata */ }
    }
    g.upsert(rootId, { name: info.label, source: 'wikidata', wikidata: info.qid, wdMatch: 'wikidata', born: info.born, died: info.died, mgp: info.mgp, loaded: true });
    g.rootId = rootId;
    g.setGen(rootId, 0);
    onProgress?.('Lignée Wikidata…', g);
    if (wikidata) {
      g.nodes.get(rootId).wdDone = true;
      await extendWithWikidata(g, rootId, up).catch(() => null);
      await extendExternal(g, -up, { mgp });
    }
    if (down > 0) await addDescendants(g, rootId, down, msg => onProgress?.(msg, g), { external: wikidata });
    dedupeGraph(g);
    return g;
  }
  let root = await loadPerson(g, rootId);
  if (!root && !viaWikidata && /^\d{8}[\dX]$/i.test(rootId)) {
    // identifiant IdRef sans thèse sur theses.fr : on tente la fiche Wikidata correspondante
    const m = await api.findWikidata({ id: rootId, hasIdref: true }).catch(() => null);
    if (m) return build('wd:' + m.qid, { up, down, wikidata, mgp, onProgress });
  }
  if (!root && isPpnId(rootId)) {
    // personne connue seulement du Sudoc (thèse ou doctorants antérieurs à 1985)
    const [nm, refs] = await Promise.all([api.idrefName(rootId).catch(() => null), api.idrefReferences(rootId)]);
    if (nm && (refs.aut.length || refs.ths.length)) {
      root = g.upsert(rootId, { nom: nm.nom, prenom: nm.prenom, name: `${nm.prenom} ${nm.nom}`.trim(), hasIdref: true, source: 'theses', loaded: true });
    }
  }
  if (!root) throw new api.ApiError('Personne introuvable sur theses.fr.', 'notfound');
  g.rootId = root.id;
  g.setGen(root.id, 0);
  const report = msg => onProgress?.(msg, g);
  report('Personne chargée');

  await ascend(g, [root.id], up, { report });
  if (wikidata) await completeWithWikidata(g, [...g.nodes.keys()], -up, report, { mgp });

  if (down > 0) await addDescendants(g, root.id, down, report, { external: wikidata });
  dedupeGraph(g);
  return g;
}

// Prolonge la lignée d'un nœud par Wikidata, sur au plus `maxDepth` générations au-dessus de lui.
async function extendWithWikidata(g, id, maxDepth = Infinity) {
  const n = g.nodes.get(id);
  const m = n.wikidata ? { qid: n.wikidata, match: n.wdMatch || 'wikidata' } : await api.findWikidata(n);
  if (!m) return;
  n.wikidata = m.qid;
  n.wdMatch = m.match;
  const rows = await api.wikidataAncestors(m.qid);
  if (!rows.length) return;
  const map = new Map([[m.qid, id]]);
  const resolve = (q, row) => {
    if (map.has(q)) return map.get(q);
    // fusion avec un nœud theses.fr existant via l'identifiant IdRef
    const nid = row?.idref && g.nodes.has(row.idref) ? row.idref : 'wd:' + q;
    map.set(q, nid);
    return nid;
  };
  // parcours en largeur depuis la personne, limité au nombre de générations restant
  const byStudent = new Map();
  for (const r of rows) {
    if (!byStudent.has(r.student)) byStudent.set(r.student, []);
    byStudent.get(r.student).push(r);
  }
  let frontier = [m.qid];
  const seen = new Set(frontier);
  const depth = new Map([[m.qid, 0]]);
  while (frontier.length) {
    const next = [];
    for (const q of frontier) {
      const sid = resolve(q);
      const sgen = g.nodes.get(sid).gen;
      if (depth.get(q) >= maxDepth) continue;
      g.nodes.get(sid).upExpanded = true;
      for (const r of byStudent.get(q) || []) {
        const aid = resolve(r.advisor, r);
        const fresh = !g.nodes.has(aid);
        g.upsert(aid, {
          name: r.label, source: 'wikidata', wikidata: r.advisor, wdMatch: 'wikidata',
          born: r.born, died: r.died, mgp: r.mgp, loaded: true, wdDone: true, // lignée Wikidata déjà complète
        });
        if (fresh) g.setGen(aid, sgen - 1);
        g.link(aid, sid, sid === id && n.wdMatch === 'nom' ? 'probable' : 'wikidata');
        if (!seen.has(r.advisor)) { seen.add(r.advisor); depth.set(r.advisor, depth.get(q) + 1); next.push(r.advisor); }
      }
    }
    frontier = next;
  }
}

// Ajoute les doctorants de `id` sur `depth` générations (Infinity = toute la descendance).
// Une génération entière est chargée en quelques requêtes groupées
// (« thèses dirigées par A OU B OU C… ») plutôt qu'une requête par personne.
export const MAX_DESCENDANTS = 2500;
const isPpn = id => /^\d{8}[\dX]$/i.test(id);

const titleKey = t => (t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
// Une personne a pu diriger des thèses avant 1985 si sa propre thèse (ou sa première activité connue) est ancienne.
function mayHaveOldStudents(n) {
  const y = n.thesis?.year || firstKnownYear(n);
  return !y || y < 1990;
}

export async function addDescendants(g, id, depth = Infinity, report, { external = true } = {}) {
  let frontier = [id];
  let added = 0;
  const counter = { get added() { return added; }, inc() { added++; } };
  for (let d = 1; d <= depth && frontier.length; d++) {
    const next = [];
    const byDir = new Map(frontier.map(f => [f, []]));
    const ppns = frontier.filter(isPpn);
    // personnes sans identifiant IdRef : ancien service « personne » en secours
    for (const f of frontier.filter(x => !isPpn(x) && !x.startsWith('these:') && g.nodes.get(x)?.source === 'theses' && !x.startsWith('nom:'))) {
      try { const n = await loadPerson(g, f); if (n?.directed) byDir.set(f, n.directed); } catch { /* ignoré */ }
    }
    for (let i = 0; i < ppns.length; i += 40) {
      const chunk = ppns.slice(i, i + 40);
      const set = new Set(chunk);
      const q = `directeursPpn:(${chunk.join(' OR ')})`;
      let debut = 0, total = Infinity;
      while (debut < total) {
        const r = await api.searchTheses(q, { debut, nombre: 500, tri: 'dateAsc' });
        total = Math.min(r.totalHits || 0, 10000);
        const list = r.theses || [];
        for (const raw of list) {
          const t = thesisInfo(raw);
          for (const dir of t.directeurs) if (set.has(dir.id)) byDir.get(dir.id).push(t);
        }
        if (!list.length) break;
        debut += list.length;
      }
    }
    // thèses où la personne est citée comme directrice sans lien IdRef (nom sans accent, sans tiret…)
    const named = ppns.map(p => g.nodes.get(p)).filter(n => n?.nom && n?.prenom);
    for (let i = 0; i < named.length; i += 20) {
      const chunk = named.slice(i, i + 20);
      const byKey = new Map(chunk.map(n => [api.nameKey(`${n.prenom} ${n.nom}`), n.id]));
      const q = `directeursNP:(${chunk.map(n => `"${api.stripAccents(`${n.nom} ${n.prenom}`).replace(/["\\]/g, '')}"`).join(' OR ')})`;
      const r = await api.searchTheses(q, { nombre: 500, tri: 'dateAsc' }).catch(() => null);
      for (const raw of r?.theses || []) {
        const t = thesisInfo(raw);
        for (const dir of t.directeurs) {
          const pid = !dir.id && byKey.get(api.nameKey(`${dir.prenom} ${dir.nom}`));
          if (pid && !byDir.get(pid).some(x => x.id === t.id)) byDir.get(pid).push(t);
        }
      }
    }
    for (const [pid, theses] of byDir) {
      const n = g.nodes.get(pid);
      if (!n) continue;
      if (isPpn(pid) || pid.startsWith('these:')) { n.nbDoctorants = theses.length; n.directed = theses; }
      n.expanded = true;
      for (const t of theses) {
        for (const a of t.auteurs) {
          if (!a.id) continue;
          const fresh = !g.nodes.has(a.id);
          if (fresh && added >= MAX_DESCENDANTS) { g.truncated = true; continue; }
          g.upsert(a.id, nodeFromRef(a, { thesis: t, theses: [t] }));
          if (fresh) { g.setGen(a.id, n.gen + 1); next.push(a.id); added++; }
          g.link(pid, a.id, 'theses');
        }
      }
    }
    // thèses antérieures à theses.fr (Sudoc) et liens relevés dans les archives
    await Promise.all(frontier.map(async pid => {
      const n = g.nodes.get(pid);
      if (!n) return;
      const extra = [];
      for (const a of await archiveLinks(pid, 'encadrant')) {
        extra.push({ id: a.eleve, data: { ...refData(a.eleve, a.eleveNom), thesis: { id: null, titre: a.these || '', year: a.annee, date: a.annee ? String(a.annee) : '', etab: '', directeurs: [], auteurs: [], external: 'Archives' } }, kind: 'archives', meta: a });
      }
      if (isPpn(pid) && mayHaveOldStudents(n)) {
        const known = new Set((n.directed || []).map(t => titleKey(t.titre)));
        for (const r of await api.sudocDirectedTheses(pid, known).catch(() => [])) {
          const au = r.auteurs[0];
          const name = `${au.prenom} ${au.nom}`.trim();
          const cid = au.ppn && isPpn(au.ppn) ? au.ppn : 'sudoc:' + normName(name).replace(/ /g, '-');
          extra.push({ id: cid, data: { ...nodeFromRef({ id: cid, nom: au.nom, prenom: au.prenom }), name, hasIdref: isPpn(cid), thesis: sudocThesis(r), ...(isPpn(cid) ? {} : { source: 'sudoc', loaded: true }) }, kind: 'sudoc', meta: { sudoc: r.ppn } });
        }
      }
      for (const c of extra) {
        if (c.id === pid || g.edges.has(pid + '>' + c.id)) continue;
        const cur = g.nodes.get(c.id);
        if (!cur && added >= MAX_DESCENDANTS) { g.truncated = true; continue; }
        if (cur?.thesis) delete c.data.thesis;
        g.upsert(c.id, c.data);
        if (!cur) { g.setGen(c.id, n.gen + 1); next.push(c.id); added++; }
        g.link(pid, c.id, c.kind, c.meta);
      }
      n.expanded = true;
    }));
    // doctorants connus ailleurs : Wikidata (thèses anciennes ou étrangères) et DataCite
    if (external) {
      report?.(`Descendance : génération ${d}, doctorants hors theses.fr…`);
      await addExternalStudents(g, frontier, next, counter);
    }
    for (const f of frontier) { const n = g.nodes.get(f); if (n) n.expanded = true; }
    report?.(`Descendance : génération ${d}, ${g.nodes.size} personnes`);
    frontier = next.filter(x => g.nodes.has(x));
  }
  dedupeGraph(g);
  return g;
}

// Retrouve dans le graphe un nœud correspondant à une personne venue d'une autre source.
function existingNode(g, { idref, qid, mgp }) {
  if (idref && g.nodes.has(idref)) return idref;
  if (qid && g.nodes.has('wd:' + qid)) return 'wd:' + qid;
  if (mgp && g.nodes.has('mgp:' + mgp)) return 'mgp:' + mgp;
  for (const n of g.nodes.values()) {
    if ((qid && n.wikidata === qid) || (mgp && String(n.mgp) === String(mgp))) return n.id;
  }
  return null;
}
// Deux écritures du même nom (« Esther M. Conwell » / « Esther Marley Conwell ») :
// même nom de famille, même prénom, initiales compatibles.
function looseSameName(a, b) {
  const ta = normName(a).split(' ').filter(Boolean), tb = normName(b).split(' ').filter(Boolean);
  if (ta.length < 2 || tb.length < 2 || ta.at(-1) !== tb.at(-1)) return false;
  const compat = (x, y) => x === y || (x.length === 1 && y.startsWith(x)) || (y.length === 1 && x.startsWith(y));
  return compat(ta[0], tb[0]);
}
// Ajoute un doctorant à `parent` ; un doctorant du même nom déjà rattaché à ce parent
// (venu d'une autre source) est réutilisé. Retourne l'identifiant retenu.
function addStudent(g, parent, sid, data, kind, next, counter, meta) {
  if (!g.nodes.has(sid) && data.name) {
    const twin = g.studentsOf(parent.id).find(x => looseSameName(g.nodes.get(x)?.name, data.name));
    if (twin) sid = twin;
  }
  if (sid === parent.id || g.edges.has(parent.id + '>' + sid)) return sid;
  const cur = g.nodes.get(sid);
  if (!cur && counter.added >= MAX_DESCENDANTS) { g.truncated = true; return null; }
  if (cur) for (const k of ['thesis', 'name', 'source', 'loaded', 'mgp', 'wikidata']) if (cur[k]) delete data[k];
  g.upsert(sid, data);
  if (!cur) { g.setGen(sid, parent.gen + 1); next.push(sid); counter.inc(); }
  g.link(parent.id, sid, kind, meta);
  return sid;
}

// Doctorants déclarés sur Wikidata (P184 / P185) et thèses à DOI encadrées (DataCite).
async function addExternalStudents(g, frontier, next, counter) {
  const nodes = frontier.map(f => g.nodes.get(f)).filter(Boolean);
  // identifiants Wikidata : déjà connus, sinon par l'IdRef (P269) ou le numéro MGP (P549)
  const needIdref = nodes.filter(n => !n.wikidata && isPpn(n.id) && !n.wdStudentsChecked).map(n => n.id);
  const needMgp = nodes.filter(n => !n.wikidata && n.mgp && !isPpn(n.id)).map(n => n.mgp);
  const [byIdref, byMgp] = await Promise.all([
    needIdref.length ? api.qidsForIdrefs(needIdref).catch(() => new Map()) : new Map(),
    needMgp.length ? api.qidsForMgp(needMgp).catch(() => new Map()) : new Map(),
  ]);
  for (const n of nodes) {
    n.wdStudentsChecked = true;
    if (!n.wikidata) n.wikidata = byIdref.get(n.id) || (n.mgp && byMgp.get(String(n.mgp))) || undefined;
  }
  const byQid = new Map(nodes.filter(n => n.wikidata).map(n => [n.wikidata, n]));
  if (byQid.size) {
    const rows = await api.wikidataStudents([...byQid.keys()]).catch(() => []);
    for (const r of rows) {
      const parent = byQid.get(r.advisor);
      if (!parent) continue;
      const idref = r.idref && isPpn(r.idref) ? r.idref : null;
      const sid = existingNode(g, { idref, qid: r.student, mgp: r.mgp }) || idref || 'wd:' + r.student;
      const data = isPpn(sid)
        ? { name: r.label, source: 'theses', wikidata: r.student, mgp: r.mgp, hasIdref: true, loaded: false }
        : { name: r.label, source: 'wikidata', wikidata: r.student, wdMatch: 'wikidata', born: r.born, died: r.died, mgp: r.mgp, loaded: true };
      addStudent(g, parent, sid, data, 'wikidata', next, counter);
    }
  }
  // DataCite : une requête par personne, donc réservé aux petites générations
  // et aux personnes hors theses.fr (thèses étrangères).
  const dcNodes = nodes.length <= 12 ? nodes.filter(n => n.nom || n.name) : [];
  await Promise.all(dcNodes.map(async n => {
    if (n.dcStudentsDone) return;
    n.dcStudentsDone = true;
    const [prenom, ...rest] = (n.prenom && n.nom) ? [n.prenom, n.nom] : (n.name || '').split(' ');
    const nom = n.nom || rest.join(' ');
    let found = await api.dataciteSupervised(nom, prenom).catch(() => []);
    // années plausibles : pas de doctorant avant la propre thèse de la personne
    const start = n.thesis?.year || (n.born ? n.born + 22 : null);
    if (start) found = found.filter(d => !d.year || d.year >= start);
    const seen = new Set();
    for (const d of found) {
      const name = `${d.author.given} ${d.author.family}`.trim();
      const k = normName(name);
      if (seen.has(k)) continue; // plusieurs versions d'une même thèse
      seen.add(k);
      const sid = g.studentsOf(n.id).find(x => normName(g.nodes.get(x)?.name) === k) || 'dc:' + k.replace(/ /g, '-');
      addStudent(g, n, sid, {
        name, nom: d.author.family, prenom: d.author.given, source: 'datacite', loaded: true,
        thesis: { id: null, doi: d.doi, titre: d.titre, year: d.year, date: d.year ? String(d.year) : '', etab: d.publisher, discipline: '', directeurs: [], auteurs: [], external: 'DataCite' },
      }, 'datacite', next, counter);
    }
  }));
}

// Mathematics Genealogy Project : doctorants (et leur descendance) des personnes dont le numéro
// MGP est connu, ajoutés après coup car le service met jusqu'à une minute à répondre.
// `startIds` : personnes dont on veut les doctorants ; `maxGen` : génération la plus basse autorisée.
export async function enrichDescendantsWithMgp(g, startIds, maxGen = Infinity, onProgress) {
  const before = g.nodes.size;
  const counter = { added: 0, inc() { this.added++; } };
  const todo = startIds.map(id => g.nodes.get(id)).filter(n => n?.mgp && !n.mgpDescDone && n.gen < maxGen).slice(0, 3);
  for (const n of todo) {
    if (n.mgpDescDone) continue;
    const recs = await api.mgpDescendants(n.mgp, { onProgress: done => onProgress?.(n, done) }).catch(() => null);
    n.mgpDescDone = true;
    if (!recs) continue;
    const rec = k => recs[k] || recs[String(k)];
    const idOf = new Map([[String(n.mgp), n.id]]);
    let frontier = [String(n.mgp)];
    const seen = new Set(frontier);
    while (frontier.length) {
      const nextK = [];
      for (const k of frontier) {
        const parent = g.nodes.get(idOf.get(k));
        const r = rec(k);
        if (!parent || !r) continue;
        parent.mgpDescDone = true;
        if (parent.gen + 1 > maxGen) continue;
        for (const s of r.descendants || []) {
          const sk = String(s);
          const sr = rec(sk);
          const sid0 = idOf.get(sk) || existingNode(g, { mgp: sk }) || 'mgp:' + sk;
          const sid = addStudent(g, parent, sid0, {
            name: sr?.name || 'MGP ' + sk, mgp: sk, source: 'mgp', loaded: true,
            thesis: sr?.year ? { titre: '', year: sr.year, date: String(sr.year), etab: sr.institution || '', directeurs: [], auteurs: [], external: 'MGP' } : null,
          }, 'mgp', [], counter);
          if (!sid || !g.nodes.has(sid)) continue;
          idOf.set(sk, sid);
          if (!g.nodes.get(sid).mgp) g.nodes.get(sid).mgp = sk;
          if (!seen.has(sk) && g.nodes.has(sid)) { seen.add(sk); nextK.push(sk); }
        }
      }
      frontier = nextK;
    }
  }
  dedupeGraph(g);
  return g.nodes.size - before;
}

// Remonte toute l'ascendance d'un nœud (bouton « Chercher ses encadrants »).
// Ajoute les encadrants d'un nœud sur `generations` générations (Infinity = toute la lignée).
// Pendant ascendant de « Afficher ses doctorants ».
export async function addAdvisors(g, id, wikidata = true, generations = Infinity) {
  const before = g.nodes.size;
  const n = g.nodes.get(id);
  if (n.source !== 'theses') {
    if (n.source === 'wikidata') await extendWithWikidata(g, id, generations).catch(() => null);
    if (!g.advisorsOf(id).length) await extendWithMgp(g, id, generations).catch(() => null);
    if (!g.advisorsOf(id).length) await extendWithDataCite(g, id).catch(() => null);
    if (!g.advisorsOf(id).length && !n.wdDone) { n.wdDone = true; await extendWithWikidata(g, id, generations).catch(() => null); }
    n.upExpanded = true;
    return g.nodes.size - before;
  }
  const startIds = new Set(g.nodes.keys());
  await ascend(g, [id], generations, {});
  if (wikidata) {
    const touched = [id, ...[...g.nodes.keys()].filter(k => !startIds.has(k))];
    await completeWithWikidata(g, touched, n.gen - generations);
  }
  dedupeGraph(g);
  return g.nodes.size - before;
}

// Ajoute à la main un encadrant à `studentId`, puis remonte sa propre lignée.
export async function addManualAdvisor(g, studentId, adv, wikidata = true) {
  setManualAdvisor(studentId, adv);
  const s = g.nodes.get(studentId);
  const fresh = !g.nodes.has(adv.id);
  g.upsert(adv.id, nodeFromRef(adv));
  if (fresh) g.setGen(adv.id, s.gen - 1);
  g.link(adv.id, studentId, 'manual');
  if (fresh) {
    await loadPerson(g, adv.id).catch(() => null);
    await addAdvisors(g, adv.id, wikidata);
  }
}
export function removeManualAdvisor(g, studentId, advId) {
  setManualAdvisor(studentId, { id: advId }, true);
  g.edges.delete(advId + '>' + studentId);
  // retire les nœuds qui ne sont plus reliés à rien
  let changed = true;
  while (changed) {
    changed = false;
    for (const id of [...g.nodes.keys()]) {
      if (id === g.rootId || g.focus?.includes(id)) continue;
      if (!g.studentsOf(id).length && !g.advisorsOf(id).length || (!g.studentsOf(id).length && g.nodes.get(id).gen < 0)) {
        for (const k of [...g.edges.keys()]) if (k.startsWith(id + '>') || k.endsWith('>' + id)) g.edges.delete(k);
        g.nodes.delete(id); changed = true;
      }
    }
  }
}

// ---- Laboratoire : graphe directeur → doctorant restreint aux thèses du labo
export function labGraph(theses) {
  const g = new Graph();
  for (const raw of theses) {
    const t = thesisInfo(raw);
    for (const a of t.auteurs) {
      if (!a.id) continue;
      g.upsert(a.id, nodeFromRef(a, { thesis: t, theses: [t] }));
      for (const d of t.directeurs) {
        if (!d.id) continue;
        if (!g.nodes.has(d.id)) g.upsert(d.id, nodeFromRef(d));
        g.link(d.id, a.id, 'theses');
      }
    }
  }
  // génération = plus long chemin depuis une racine (directeurs sans directeur dans le labo)
  const memo = new Map();
  const depth = (id, stack = new Set()) => {
    if (memo.has(id)) return memo.get(id);
    if (stack.has(id)) return 0;
    stack.add(id);
    const ps = g.advisorsOf(id);
    const v = ps.length ? 1 + Math.max(...ps.map(p => depth(p, stack))) : 0;
    stack.delete(id);
    memo.set(id, v);
    return v;
  };
  for (const n of g.nodes.values()) { n.gen = depth(n.id); n._genSet = true; }
  return g;
}

// ---- Cousinage : plus proche ancêtre académique commun à deux personnes
// gA, gB : arbres d'ascendance construits par build() pour chacune.
// Retourne null si aucun ancêtre commun, sinon le graphe des deux chemins qui
// descendent de l'ancêtre commun (génération 0) jusqu'aux deux personnes.
function ascentDistances(g) {
  const dist = new Map([[g.rootId, 0]]), next = new Map();
  const queue = [g.rootId];
  while (queue.length) {
    const id = queue.shift();
    for (const a of g.advisorsOf(id)) {
      if (dist.has(a)) continue;
      dist.set(a, dist.get(id) + 1);
      next.set(a, id); // l'élève par lequel on a atteint ce directeur
      queue.push(a);
    }
  }
  return { dist, next };
}
// Une même personne peut porter un identifiant IdRef dans un arbre et Wikidata dans l'autre.
function identityKeys(g, id) {
  const n = g.nodes.get(id), k = [id];
  if (n?.wikidata) k.push('wd:' + n.wikidata);
  if (n?.mgp) k.push('mgp:' + n.mgp);
  return k;
}

export function findKinship(gA, gB) {
  const A = ascentDistances(gA), B = ascentDistances(gB);
  const U = unify([gA, gB], new Set([gA.rootId, gB.rootId]));
  const index = new Map();
  for (const [id, d] of B.dist) {
    const k = U(1, id);
    if (!index.has(k) || B.dist.get(index.get(k)) > d) index.set(k, id);
  }
  let best = [], score = Infinity;
  for (const [id, d1] of A.dist) {
    const idB = index.get(U(0, id));
    if (!idB) continue;
    const d2 = B.dist.get(idB);
    const s = (d1 + d2) * 1000 + Math.max(d1, d2);
    if (s < score) { score = s; best = []; }
    if (s === score) best.push({ a: id, b: idB, d1, d2 });
  }
  if (!best.length) return null;

  const g = new Graph();
  const copy = (src, id, gen) => {
    const { gen: _g, _genSet, ...data } = src.nodes.get(id);
    g.upsert(id, data);
    g.setGen(id, gen);
  };
  const kind = (src, a, s) => src.edges.get(a + '>' + s)?.kind || 'theses';
  for (const ca of best) {
    copy(gA, ca.a, 0);
    let cur = ca.a, depth = 0;
    while (cur !== gA.rootId) {
      const s = A.next.get(cur);
      copy(gA, s, ++depth);
      g.link(cur, s, kind(gA, cur, s));
      cur = s;
    }
    let prev = ca.a; cur = ca.b; depth = 0;
    while (cur !== gB.rootId) {
      const s = B.next.get(cur);
      copy(gB, s, ++depth);
      g.link(prev, s, kind(gB, cur, s));
      prev = s; cur = s;
    }
  }
  g.focus = [gA.rootId, gB.rootId];
  return { graph: g, d1: best[0].d1, d2: best[0].d2, ancestors: best.map(b => g.nodes.get(b.a)) };
}

// Nom de la relation, à la manière de la généalogie familiale.
export function kinshipLabel(d1, d2) {
  if (!d1 && !d2) return { short: 'la même personne', long: 'Il s\'agit de la même personne.' };
  const anc = n => n === 1 ? 'directeur ou directrice de thèse' : n === 2 ? 'grand-parent académique' : n === 3 ? 'arrière-grand-parent académique' : `ancêtre académique à la ${n}ᵉ génération`;
  if (!d1) return { short: anc(d2), direct: 'A' };
  if (!d2) return { short: anc(d1), direct: 'B' };
  const c = Math.min(d1, d2) - 1, r = Math.abs(d1 - d2);
  const gap = r ? ` avec ${r} génération${r > 1 ? 's' : ''} d'écart` : '';
  if (c === 0 && !r) return { short: 'frères et sœurs de thèse', note: 'Même directeur ou directrice de thèse.' };
  if (c === 0) return { short: `${'grand-'.repeat(r - 1)}oncle ou tante et ${'petit-'.repeat(r - 1)}neveu ou nièce de thèse` };
  const name = c === 1 ? 'cousins germains' : c === 2 ? 'cousins issus de germains' : `cousins au ${c}ᵉ degré`;
  return { short: `${name} de thèse${gap}` };
}

// ---- Généalogie d'un groupe : arbres de plusieurs personnes fusionnés en un seul graphe
// graphs : arbres construits par build() pour chaque membre (ascendance).
export function mergeGroup(graphs) {
  const g = new Graph();
  // une même personne peut porter des identifiants différents d'un arbre à l'autre
  const U = unify(graphs, new Set(graphs.map(x => x.rootId)));
  graphs.forEach((src, gi) => {
    const idOf = id => U(gi, id);
    for (const n of src.nodes.values()) {
      const { gen: _g, _genSet, ...data } = n;
      const cid = idOf(n.id);
      if (g.nodes.has(cid)) {
        const to = g.nodes.get(cid);
        for (const [k, v] of Object.entries(data)) if (k !== 'id' && (to[k] === undefined || to[k] === null || to[k] === '')) to[k] = v;
      } else g.upsert(cid, { ...data, id: cid });
    }
    for (const e of src.edges.values()) { const f = idOf(e.from), t = idOf(e.to); if (f !== t) g.link(f, t, e.kind, e.meta); }
  });
  const members = [...new Set(graphs.map((x, gi) => U(gi, x.rootId)))];
  g.focus = members;

  // générations : chaque parent au moins une rangée au-dessus de tous ses élèves
  const memo = new Map();
  const level = (id, stack = new Set()) => {
    if (memo.has(id)) return memo.get(id);
    if (stack.has(id)) return 0;
    stack.add(id);
    const kids = g.studentsOf(id);
    const v = kids.length ? Math.min(...kids.map(k => level(k, stack))) - 1 : 0;
    stack.delete(id);
    memo.set(id, v);
    return v;
  };
  for (const n of g.nodes.values()) { n.gen = level(n.id); n._genSet = true; }

  // distances de chaque membre à ses ancêtres
  const dist = new Map();
  for (const m of members) {
    const d = new Map([[m, 0]]);
    const q = [m];
    while (q.length) {
      const id = q.shift();
      for (const a of g.advisorsOf(id)) if (!d.has(a)) { d.set(a, d.get(id) + 1); q.push(a); }
    }
    dist.set(m, d);
  }
  // liens deux à deux : plus proche ancêtre commun
  const relations = [];
  for (let i = 0; i < members.length; i++) {
    for (let j = i + 1; j < members.length; j++) {
      const A = dist.get(members[i]), B = dist.get(members[j]);
      let best = null;
      for (const [id, d1] of A) {
        const d2 = B.get(id);
        if (d2 === undefined) continue;
        const s = (d1 + d2) * 1000 + Math.max(d1, d2);
        if (!best || s < best.s) best = { s, d1, d2, cas: [id] };
        else if (s === best.s) best.cas.push(id);
      }
      if (best) relations.push({ a: members[i], b: members[j], d1: best.d1, d2: best.d2, ancestors: best.cas });
    }
  }
  relations.sort((x, y) => (x.d1 + x.d2) - (y.d1 + y.d2));
  // groupes de personnes reliées entre elles
  const parent = new Map(members.map(m => [m, m]));
  const find = x => (parent.get(x) === x ? x : (parent.set(x, find(parent.get(x))), parent.get(x)));
  for (const r of relations) parent.set(find(r.a), find(r.b));
  const comps = new Map();
  for (const m of members) { const r = find(m); if (!comps.has(r)) comps.set(r, []); comps.get(r).push(m); }
  return { graph: g, members, relations, components: [...comps.values()].sort((a, b) => b.length - a.length) };
}

// ---- Une même personne vue par plusieurs sources (theses.fr, Wikidata, MGP, DataCite)
// Règles prudentes : identifiants identiques → même personne ; deux fiches theses.fr (IdRef)
// différentes ne sont jamais fusionnées ; sinon nom identique (particules ignorées) ou
// prénom et nom compatibles, avec des dates de thèse plausibles des deux côtés.
const PARTICLES = new Set(['de', 'du', 'des', 'la', 'le', 'les', 'von', 'van', 'der', 'den', 'di', 'da', 'del', 'della', 'd', 'y', 'e', 'of']);
function nameTokens(name) { return normName(name).split(' ').filter(t => t && !PARTICLES.has(t)); }
function thesisWindow(n) {
  const ty = n.thesis && !n.thesis.enCours ? n.thesis.year : n.extThesis?.year;
  if (ty) return [ty - 3, ty + 3];
  if (n.born) return [n.born + 18, n.born + 48];
  if (n.died) return [n.died - 75, n.died - 20];
  return null;
}
const fromThesesFr = n => isPpnId(n.id) || n.id.startsWith('these:');
export function samePerson(a, b) {
  if (a.id === b.id) return true;
  if (a.wikidata && b.wikidata) return a.wikidata === b.wikidata;
  if (a.mgp && b.mgp) return String(a.mgp) === String(b.mgp);
  if (a.orcid && b.orcid) return a.orcid === b.orcid;
  if (fromThesesFr(a) && fromThesesFr(b)) return false;
  const ta = nameTokens(a.name), tb = nameTokens(b.name);
  if (!ta.length || !tb.length || ta[ta.length - 1] !== tb[tb.length - 1]) return false;
  const fa = ta[0], fb = tb[0];
  const firstOk = fa === fb || (fa.length === 1 && fb.startsWith(fa)) || (fb.length === 1 && fa.startsWith(fb));
  if (!firstOk) return false;
  const exact = ta.join(' ') === tb.join(' ');
  const ya = thesisWindow(a), yb = thesisWindow(b);
  if (ya && yb) return ya[0] <= yb[1] && yb[0] <= ya[1] && (exact || ta.length === tb.length || Math.abs(ta.length - tb.length) === 1);
  // dates inconnues d'un côté : seulement un nom identique, et jamais pour une fiche theses.fr
  return exact && !fromThesesFr(a) && !fromThesesFr(b);
}
const idPriority = id => (isPpnId(id) ? 0 : id.startsWith('these:') ? 1 : id.startsWith('wd:') ? 2 : id.startsWith('mgp:') ? 3 : id.startsWith('orcid:') ? 4 : 5);

// Regroupe les nœuds de plusieurs graphes qui désignent la même personne ;
// retourne (indice du graphe, id) → identifiant retenu.
export function unify(graphs, keep = new Set()) {
  const parent = new Map();
  const find = k => { while (parent.get(k) !== k) { parent.set(k, parent.get(parent.get(k))); k = parent.get(k); } return k; };
  const union = (a, b) => { a = find(a); b = find(b); if (a !== b) parent.set(a, b); };
  const all = [];
  graphs.forEach((g, gi) => { for (const n of g.nodes.values()) { const k = gi + '|' + n.id; parent.set(k, k); all.push({ k, n }); } });
  const byKey = new Map();
  for (const { k, n } of all) {
    for (const key of [n.id, n.wikidata && 'wd:' + n.wikidata, n.mgp && 'mgp:' + n.mgp, n.orcid && 'orcid:' + n.orcid]) {
      if (!key) continue;
      if (byKey.has(key)) union(k, byKey.get(key)); else byKey.set(key, k);
    }
  }
  const byLast = new Map();
  for (const x of all) {
    const t = nameTokens(x.n.name);
    if (!t.length) continue;
    const l = t[t.length - 1];
    if (!byLast.has(l)) byLast.set(l, []);
    byLast.get(l).push(x);
  }
  for (const list of byLast.values()) {
    if (list.length > 300) continue;
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
      if (find(list[i].k) !== find(list[j].k) && samePerson(list[i].n, list[j].n)) union(list[i].k, list[j].k);
    }
  }
  const groups = new Map();
  for (const { k, n } of all) { const r = find(k); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(n.id); }
  const canon = new Map();
  for (const ids of groups.values()) {
    const best = ids.find(id => keep.has(id)) || [...ids].sort((x, y) => idPriority(x) - idPriority(y))[0];
    for (const id of ids) canon.set(id, best);
  }
  return (gi, id) => canon.get(id) ?? canon.get(find(gi + '|' + id)) ?? id;
}

// Fusionne dans un graphe les nœuds qui désignent la même personne.
export function dedupeGraph(g) {
  const keep = new Set([g.rootId, ...(g.focus || [])].filter(Boolean));
  const U = unify([g], keep);
  let merged = 0;
  for (const id of [...g.nodes.keys()]) {
    const c = U(0, id);
    if (c === id || !g.nodes.has(c)) continue;
    const from = g.nodes.get(id), to = g.nodes.get(c);
    for (const [k, v] of Object.entries(from)) {
      if (k === 'id' || k === 'gen' || k === '_genSet') continue;
      if (to[k] === undefined || to[k] === null || to[k] === '' || (Array.isArray(to[k]) && !to[k].length)) to[k] = v;
    }
    to.gen = Math.min(to.gen, from.gen);
    for (const [k, e] of [...g.edges]) {
      if (e.from !== id && e.to !== id) continue;
      g.edges.delete(k);
      const f = e.from === id ? c : e.from, t = e.to === id ? c : e.to;
      if (f !== t) g.link(f, t, e.kind, e.meta);
    }
    g.nodes.delete(id);
    merged++;
  }
  return merged;
}
