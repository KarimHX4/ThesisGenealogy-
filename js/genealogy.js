// Construction de l'arbre généalogique académique d'une personne.
// Parents = directeurs / directrices de thèse ; enfants = doctorants.
import * as api from './api.js?v=10';

const ROLE_AUTEUR = 'auteur';
const ROLE_DIR = 'directeur de thèse';

export function thesisInfo(t) {
  if (!t) return null;
  const date = t.date_soutenance || t.dateSoutenance || t.date_inscription || t.datePremiereInscriptionDoctorat;
  return {
    id: t.id || t.nnt,
    titre: t.titre || t.titrePrincipal || '',
    date,
    year: api.yearOf(date),
    discipline: t.discipline || '',
    etab: t.etablissement_soutenance?.nom || t.etabSoutenanceN || '',
    status: t.status || '',
    enCours: /cours/i.test(t.status || ''),
    directeurs: (t.directeurs || []).map(d => ({ id: d.id || d.ppn, nom: d.nom, prenom: d.prenom })),
    auteurs: (t.auteurs || []).map(d => ({ id: d.id || d.ppn, nom: d.nom, prenom: d.prenom })),
    partenaires: t.partenairesDeRecherche || [],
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
  link(from, to, kind = 'theses') {
    if (from === to) return;
    const key = from + '>' + to;
    if (!this.edges.has(key)) this.edges.set(key, { from, to, kind });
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
    name: api.fullName(ref), source: 'theses', loaded: false, ...extra,
  };
}

// Charge une personne et l'intègre au graphe (fusionne si déjà présente).
export async function loadPerson(g, id) {
  const p = await api.getPerson(id);
  if (!p) return null;
  return g.upsert(p.id, nodeFromPerson(p));
}

/**
 * Construit l'arbre autour de `rootId`.
 * opts : up (générations d'ancêtres), down (générations de doctorants), wikidata (bool),
 *        onProgress(message, graph) appelé régulièrement pour un rendu progressif.
 */
export async function build(rootId, { up = Infinity, down = Infinity, wikidata = true, onProgress } = {}) {
  const g = new Graph();
  const root = await loadPerson(g, rootId);
  if (!root) throw new api.ApiError('Personne introuvable sur theses.fr.', 'notfound');
  g.rootId = root.id;
  g.setGen(root.id, 0);
  const report = msg => onProgress?.(msg, g);
  report('Personne chargée');

  // ---- ascendance theses.fr
  let frontier = [root.id];
  const roots = []; // nœuds sans directeur connu dans theses.fr
  for (let gen = 1; gen <= up && frontier.length; gen++) {
    const next = [];
    await Promise.all(frontier.map(async id => {
      const n = g.nodes.get(id);
      if (!n.loaded) { try { await loadPerson(g, id); } catch { /* on garde le nœud partiel */ } }
      const dirs = new Map();
      for (const t of n.theses || []) for (const d of t.directeurs) if (d.id) dirs.set(d.id, d);
      if (!dirs.size) { roots.push(id); return; }
      for (const d of dirs.values()) {
        const fresh = !g.nodes.has(d.id);
        g.upsert(d.id, nodeFromRef(d));
        if (fresh) { g.setGen(d.id, -gen); next.push(d.id); }
        g.link(d.id, id, 'theses');
      }
    }));
    // charge les directeurs de cette génération (leurs propres thèses)
    await Promise.all(next.map(id => loadPerson(g, id).catch(() => null)));
    report(`Génération ${gen} : ${g.nodes.size} personnes`);
    frontier = next;
  }
  // nœuds du dernier niveau : on ne sait pas s'ils ont des directeurs → testés pour Wikidata seulement s'il reste de la marge
  for (const id of frontier) {
    const n = g.nodes.get(id);
    const hasDirs = (n.theses || []).some(t => t.directeurs.length);
    if (!hasDirs) roots.push(id);
  }

  // ---- compléments Wikidata (thèses antérieures à 1985, à l'étranger…)
  if (wikidata) {
    report('Recherche de compléments sur Wikidata…');
    const candidates = [...new Set(roots)].filter(id => -g.nodes.get(id).gen < up);
    await Promise.all(candidates.map(id => extendWithWikidata(g, id, up).catch(() => null)));
    report('Compléments Wikidata intégrés');
  }

  // ---- descendance
  if (down > 0) await addDescendants(g, root.id, down, report);
  return g;
}

async function extendWithWikidata(g, id, up) {
  const n = g.nodes.get(id);
  const m = await api.findWikidata(n);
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
  while (frontier.length) {
    const next = [];
    for (const q of frontier) {
      const sid = resolve(q);
      const sgen = g.nodes.get(sid).gen;
      if (-sgen >= up) continue;
      for (const r of byStudent.get(q) || []) {
        const aid = resolve(r.advisor, r);
        const fresh = !g.nodes.has(aid);
        g.upsert(aid, {
          name: r.label, source: 'wikidata', wikidata: r.advisor, wdMatch: 'wikidata',
          born: r.born, died: r.died, mgp: r.mgp, loaded: true,
        });
        if (fresh) g.setGen(aid, sgen - 1);
        g.link(aid, sid, sid === id && n.wdMatch === 'nom' ? 'probable' : 'wikidata');
        if (!seen.has(r.advisor)) { seen.add(r.advisor); next.push(r.advisor); }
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

export async function addDescendants(g, id, depth = Infinity, report) {
  let frontier = [id];
  let added = 0;
  for (let d = 1; d <= depth && frontier.length; d++) {
    const next = [];
    const byDir = new Map(frontier.map(f => [f, []]));
    const ppns = frontier.filter(isPpn);
    // personnes sans identifiant IdRef : ancien service « personne » en secours
    for (const f of frontier.filter(x => !isPpn(x))) {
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
    for (const [pid, theses] of byDir) {
      const n = g.nodes.get(pid);
      if (!n) continue;
      if (isPpn(pid)) { n.nbDoctorants = theses.length; n.directed = theses; }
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
    report?.(`Descendance : génération ${d}, ${g.nodes.size} personnes`);
    frontier = next;
  }
  return g;
}

// Ajoute les directeurs d'un nœud (remonter d'une génération à la demande).
export async function addAdvisors(g, id) {
  let n = g.nodes.get(id);
  if (!n.loaded && n.source === 'theses') n = await loadPerson(g, id) || n;
  const added = [];
  for (const t of n.theses || []) {
    for (const d of t.directeurs) {
      if (!d.id) continue;
      const fresh = !g.nodes.has(d.id);
      g.upsert(d.id, nodeFromRef(d));
      if (fresh) { g.setGen(d.id, n.gen - 1); added.push(d.id); }
      g.link(d.id, id, 'theses');
    }
  }
  await Promise.all(added.map(a => loadPerson(g, a).catch(() => null)));
  if (!added.length && n.source === 'theses') await extendWithWikidata(g, id, -n.gen + 3).catch(() => null);
  return added.length;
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
