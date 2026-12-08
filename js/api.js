// Accès aux sources de données : theses.fr (principale), Wikidata et IdRef (compléments).
// Toutes ces API sont interrogées directement depuis le navigateur (CORS / JSONP).

export const THESES_API = 'https://theses.fr/api/v1';
const WIKIDATA_SPARQL = 'https://query.wikidata.org/sparql';
const IDREF_SOLR = 'https://www.idref.fr/Sru/Solr';

// Possibilité de brancher des données simulées (tests hors ligne).
const MOCK = typeof window !== 'undefined' ? window.__THESES_MOCK__ : null;

// ---------- utilitaires ----------
const cache = new Map();

function memo(key, fn) {
  if (cache.has(key)) return cache.get(key);
  const p = fn().catch(err => { cache.delete(key); throw err; });
  cache.set(key, p);
  return p;
}

// Limiteur de concurrence : évite de saturer theses.fr.
function limiter(max) {
  let active = 0;
  const queue = [];
  const next = () => {
    if (active >= max || !queue.length) return;
    active++;
    const { fn, res, rej } = queue.shift();
    fn().then(res, rej).finally(() => { active--; next(); });
  };
  return fn => new Promise((res, rej) => { queue.push({ fn, res, rej }); next(); });
}
const limitTheses = limiter(4);
const limitWd = limiter(3);

export class ApiError extends Error {
  constructor(message, kind) { super(message); this.kind = kind; }
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
const hostOf = url => (url.includes('wikidata') ? 'Wikidata' : url.includes('idref') ? 'IdRef' : 'theses.fr');

// Requête JSON avec une nouvelle tentative en cas de coupure ou d'erreur serveur passagère.
async function getJSON(url, opts = {}, retries = 1) {
  if (MOCK) return MOCK(url);
  let resp;
  try {
    // délai maximal : une requête bloquée ne doit pas figer toute la construction
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), url.includes('wikidata') ? 40000 : 30000);
    try { resp = await fetch(url, { headers: { Accept: 'application/json' }, signal: ctrl.signal, ...opts }); }
    finally { clearTimeout(timer); }
  } catch (e) {
    if (url.includes('wikidata')) throw new ApiError('Wikidata ne répond pas', 'network');
    if (retries > 0) { await sleep(1500); return getJSON(url, opts, retries - 1); }
    throw new ApiError(`${hostOf(url)} ne répond pas pour le moment (panne ou maintenance de leur côté). Réessayez dans quelques minutes.`, 'network');
  }
  if (resp.status === 404) return null;
  if (resp.status >= 500 && retries > 0) { await sleep(1500); return getJSON(url, opts, retries - 1); }
  if (!resp.ok) throw new ApiError(`${hostOf(url)} a renvoyé une erreur ${resp.status}. Réessayez dans quelques minutes.`, 'http');
  return resp.json();
}

// Échappement de la syntaxe Lucene/Elasticsearch (query_string).
export function escapeQuery(s) {
  return s.replace(/[+\-=&|><!(){}\[\]^"~*?:\\/]/g, ' ').replace(/\s+/g, ' ').trim();
}
function luceneTerms(s) {
  return escapeQuery(s).split(' ').filter(Boolean);
}

export function yearOf(date) {
  const m = date && String(date).match(/(\d{4})/);
  return m ? +m[1] : null;
}

// Les noms sont parfois tout en majuscules : on les rend lisibles.
export function prettyName(s) {
  if (!s) return '';
  if (s !== s.toUpperCase()) return s;
  return s.toLowerCase().replace(/(^|[\s\-'’])(\p{L})/gu, (m, a, b) => a + b.toUpperCase());
}

export function fullName(p) {
  return [prettyName(p.prenom), prettyName(p.nom)].filter(Boolean).join(' ');
}

// Clé de comparaison des noms : sans accents, majuscules, tirets ni apostrophes
// (« Lachièze-Rey » = « LACHIEZE REY » = « Lachieze-rey »).
export function nameKey(s) {
  return (s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}
export const stripAccents = s => (s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '');

// ---------- theses.fr : personnes ----------
// Recherche sur mots entiers ; les débuts de noms passent par completePersons().
export function searchPersons(q, nombre = 8) {
  const terms = luceneTerms(q);
  if (!terms.length) return Promise.resolve({ totalHits: 0, personnes: [] });
  const url = `${THESES_API}/personnes/recherche/?q=${encodeURIComponent(terms.join(' '))}&debut=0&nombre=${nombre}&tri=pertinence`;
  return getJSON(url).then(r => r || { totalHits: 0, personnes: [] });
}

// Retrouve la fiche IdRef d'une personne citée sans identifiant (nom écrit sans accent, sans tiret…).
// Retourne la fiche seulement si une seule personne avec IdRef porte exactement ce nom (aux accents près).
export function resolvePersonByName(prenom, nom) {
  const key = nameKey(`${prenom || ''} ${nom || ''}`);
  if (!key.includes(' ')) return Promise.resolve(null);
  return memo('byname:' + key, async () => {
    const queries = [...new Set([`${prenom} ${nom}`, stripAccents(`${prenom} ${nom}`)])];
    const lists = await Promise.all(queries.map(q => searchPersons(q, 20).then(r => r.personnes || []).catch(() => [])));
    const cands = new Map();
    for (const p of lists.flat()) {
      if (p.has_idref && p.id && nameKey(`${p.prenom} ${p.nom}`) === key) cands.set(p.id, p);
    }
    if (cands.size > 1) {
      // homonymes : on ne garde que ceux qui dirigent des thèses, s'il n'en reste qu'un
      const dirs = [...cands.values()].filter(p => (p.roles?.['Directeur / Directrice'] || 0) > 0);
      return dirs.length === 1 ? { id: dirs[0].id, nom: dirs[0].nom, prenom: dirs[0].prenom } : null;
    }
    const p = [...cands.values()][0];
    return p ? { id: p.id, nom: p.nom, prenom: p.prenom } : null;
  });
}

// Autocomplétion native de theses.fr (préfixe sur nom et prénom).
export function completePersons(q) {
  const t = q.trim();
  if (t.length < 2) return Promise.resolve([]);
  return getJSON(`${THESES_API}/personnes/completion?q=${encodeURIComponent(t)}`)
    .then(r => (r?.personnes || []).filter(x => x.id && x.suggestion))
    .catch(() => []);
}

// Fiche d'une personne. On la reconstruit à partir de la recherche de thèses
// (thèses dont elle est l'autrice ou la directrice) : c'est le service le plus fiable
// de theses.fr. Le service « personne » sert de secours pour les identifiants sans IdRef.
export function getPerson(id) {
  return memo('p:' + id, async () => {
    let p = null;
    if (id.startsWith('these:')) return personFromThesis(id);
    if (/^\d{8}[\dX]$/i.test(id)) p = await personFromTheses(id);
    if (!p) {
      try {
        p = await limitTheses(() => getJSON(`${THESES_API}/personnes/personne/${encodeURIComponent(id)}`));
      } catch (e) {
        // personne inconnue de theses.fr (erreur 400 « Person not found ») : pas une panne
        if (e.kind === 'http') return null;
        throw e;
      }
    }
    return p;
  });
}

// Doctorants sans identifiant IdRef (le plus souvent : thèse en cours).
// theses.fr n'a pas de fiche personne pour eux ; on les identifie par leur sujet de thèse
// (identifiant « these:<id de la thèse> ») et on reconstruit la fiche à partir de la thèse.
async function personFromThesis(id) {
  const tid = id.slice(6);
  const t = await limitTheses(() => getJSON(`${THESES_API}/theses/these/${encodeURIComponent(tid)}`));
  if (!t) return null;
  const a = (t.auteurs || [])[0] || {};
  return {
    id, nom: a.nom || '', prenom: a.prenom || '', has_idref: false,
    theses: { 'auteur': [{ ...t, id: tid }], 'directeur de thèse': [] },
  };
}

// Identifiant d'affichage d'une personne de la recherche theses.fr.
export function personId(p) {
  if (!p.has_idref && p.theses?.length === 1) return 'these:' + p.theses[0];
  return p.id;
}

async function personFromTheses(ppn) {
  const res = await searchTheses(`auteursPpn:(${ppn}) OR directeursPpn:(${ppn})`, { nombre: 500, tri: 'dateAsc' });
  const list = res.theses || [];
  if (!list.length) return null;
  const auteur = [], dirige = [];
  let who = null;
  for (const t of list) {
    const a = (t.auteurs || []).find(x => x.ppn === ppn);
    const d = (t.directeurs || []).find(x => x.ppn === ppn);
    who = who || a || d;
    if (a) auteur.push(t);
    if (d) dirige.push(t);
  }
  return {
    id: ppn, nom: who?.nom || '', prenom: who?.prenom || '', has_idref: true,
    theses: { 'auteur': auteur, 'directeur de thèse': dirige },
  };
}

// ---------- theses.fr : thèses / laboratoires ----------
export function searchTheses(q, { debut = 0, nombre = 100, tri = '' } = {}) {
  const url = `${THESES_API}/theses/recherche/?q=${encodeURIComponent(q)}&debut=${debut}&nombre=${nombre}${tri ? '&tri=' + tri : ''}`;
  return limitTheses(() => getJSON(url)).then(r => r || { totalHits: 0, theses: [] });
}

const norm = s => (s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

// Organismes : laboratoires (partenaires de recherche) ou établissements de soutenance.
export const ORG_FIELDS = {
  lab: { n: 'partenairesRechercheN', ppn: 'partenairesRecherchePpn',
    list: t => (t.partenairesDeRecherche || []).map(p => ({ ppn: p.ppn, nom: p.nom })) },
  etab: { n: 'etabSoutenanceN', ppn: 'etabSoutenancePpn',
    list: t => (t.etabSoutenanceN ? [{ ppn: t.etabSoutenancePpn, nom: t.etabSoutenanceN }] : []) },
};

// Recherche d'organismes à partir d'un texte :
// 1) via les thèses theses.fr où un organisme de ce type correspond ;
// 2) en complément, via le référentiel IdRef (sigles, intitulés officiels).
export async function searchLabs(text, kind = 'lab') {
  const F = ORG_FIELDS[kind];
  const terms = luceneTerms(text);
  if (!terms.length) return [];
  const labs = new Map();
  const words = terms.map(norm);

  const fromTheses = searchTheses(`${F.n}:(${terms.join(' AND ')})`, { nombre: 400, tri: 'dateDesc' })
    .then(res => {
      for (const t of res.theses || []) {
        for (const p of F.list(t)) {
          const n = norm(p.nom);
          if (!words.every(w => n.includes(w))) continue;
          const key = p.ppn || 'n:' + p.nom;
          const cur = labs.get(key) || { key, ppn: p.ppn || null, nom: p.nom, count: 0, sample: true };
          cur.count++;
          labs.set(key, cur);
        }
      }
    });

  const fromIdref = idrefOrganisations(terms).catch(() => []);
  const [, idref] = await Promise.all([fromTheses, fromIdref]);

  // Organismes trouvés uniquement dans IdRef : on vérifie qu'ils ont des thèses.
  const extra = idref.filter(o => !labs.has(o.ppn)).slice(0, 8);
  await Promise.all(extra.map(async o => {
    try {
      const r = await searchTheses(`${F.ppn}:(${o.ppn})`, { nombre: 1 });
      if (r.totalHits > 0) labs.set(o.ppn, { key: o.ppn, ppn: o.ppn, nom: o.nom, count: r.totalHits, sample: false, idref: true });
    } catch { /* ignoré */ }
  }));

  return [...labs.values()].sort((a, b) => b.count - a.count).slice(0, 25);
}

// IdRef Solr en JSONP (le service ne renvoie pas d'en-têtes CORS).
let jsonpSeq = 0;
function jsonp(url, timeout = 8000) {
  if (MOCK) return Promise.resolve(MOCK(url));
  return new Promise((resolve, reject) => {
    const cb = `__idref_cb_${Date.now()}_${jsonpSeq++}`;
    const s = document.createElement('script');
    const clean = () => { delete window[cb]; s.remove(); clearTimeout(t); };
    const t = setTimeout(() => { clean(); reject(new Error('timeout')); }, timeout);
    window[cb] = data => { clean(); resolve(data); };
    s.onerror = () => { clean(); reject(new Error('jsonp')); };
    s.src = url + (url.includes('?') ? '&' : '?') + 'json.wrf=' + cb;
    document.head.appendChild(s);
  });
}

async function idrefOrganisations(terms) {
  const q = `corpname_t:(${terms.join(' AND ')}) AND recordtype_z:b`;
  const url = `${IDREF_SOLR}?q=${encodeURIComponent(q)}&fl=ppn_z,affcourt_z&rows=15&wt=json`;
  const data = await jsonp(url);
  return (data?.response?.docs || []).map(d => ({ ppn: d.ppn_z, nom: d.affcourt_z }))
    .filter(d => d.ppn && d.nom);
}

// Toutes les thèses d'un laboratoire (pagination).
export async function labTheses(lab, onProgress, max = lab.kind === 'etab' ? 6000 : 3000) {
  const F = ORG_FIELDS[lab.kind || 'lab'];
  const q = lab.ppn ? `${F.ppn}:(${lab.ppn})` : `${F.n}:("${lab.nom.replace(/"/g, '')}")`;
  const page = 500;
  const first = await searchTheses(q, { nombre: page, tri: 'dateAsc' });
  const total = Math.min(first.totalHits || 0, max);
  const all = [...(first.theses || [])];
  onProgress?.(all.length, total);
  for (let debut = page; debut < total; debut += page) {
    const r = await searchTheses(q, { debut, nombre: page, tri: 'dateAsc' });
    all.push(...(r.theses || []));
    onProgress?.(all.length, total);
  }
  return { theses: all, totalHits: first.totalHits || 0 };
}

// ---------- Wikidata : directeurs antérieurs à 1985 / hors de France ----------
// Mémoire durable dans le navigateur (7 jours) pour les sources lentes : Wikidata, DataCite.
const STORE_TTL = 7 * 24 * 3600 * 1000;
function hash(str) { let h = 5381; for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) | 0; return (h >>> 0).toString(36); }
function storeGet(key) {
  try {
    const v = JSON.parse(localStorage.getItem('tg:' + hash(key)) || 'null');
    return v && v.k === key && Date.now() - v.t < STORE_TTL ? v.d : undefined;
  } catch { return undefined; }
}
function storeSet(key, data) {
  const item = JSON.stringify({ k: key, t: Date.now(), d: data });
  if (item.length > 400000) return;
  try { localStorage.setItem('tg:' + hash(key), item); }
  catch {
    // stockage plein : on efface les anciennes réponses et on réessaie une fois
    try { Object.keys(localStorage).filter(k => k.startsWith('tg:')).forEach(k => localStorage.removeItem(k)); localStorage.setItem('tg:' + hash(key), item); } catch { /* tant pis */ }
  }
}
async function cachedJSON(key, fetcher) {
  const hit = storeGet(key);
  if (hit !== undefined) return hit;
  const data = await fetcher();
  if (data) storeSet(key, data);
  return data;
}

function sparql(query) {
  const url = `${WIKIDATA_SPARQL}?format=json&query=${encodeURIComponent(query)}`;
  return memo('wd:' + query, () => cachedJSON('wd:' + query, () => limitWd(() => getJSON(url))));
}
const qid = uri => uri && uri.split('/').pop();
const val = (b, k) => b[k]?.value;

// Trouve l'entité Wikidata correspondant à une personne.
// Correspondance « certaine » par identifiant IdRef (P269), sinon « probable » par nom exact,
// uniquement si un seul humain portant ce nom a un directeur ou des doctorants renseignés.
export async function findWikidata(person) {
  if (person.hasIdref && /^\d{8}[\dX]$/i.test(person.id)) {
    const r = await sparql(`SELECT ?p WHERE { ?p wdt:P269 "${person.id}" } LIMIT 2`);
    const rows = r?.results?.bindings || [];
    if (rows.length === 1) return { qid: qid(val(rows[0], 'p')), match: 'idref' };
  }
  const label = fullName(person).replace(/["\\]/g, '');
  if (!label.includes(' ')) return null;
  const r = await sparql(`SELECT DISTINCT ?p WHERE {
    VALUES ?l { "${label}"@fr "${label}"@en "${label}"@mul }
    ?p rdfs:label ?l ; wdt:P31 wd:Q5 .
    FILTER EXISTS { { ?p wdt:P184 [] } UNION { ?p wdt:P185 [] } UNION { [] wdt:P184 ?p } }
  } LIMIT 3`);
  const rows = r?.results?.bindings || [];
  if (rows.length === 1) return { qid: qid(val(rows[0], 'p')), match: 'nom' };
  return null;
}

// Ascendance complète (directeurs de thèse, P184) d'une entité Wikidata.
export async function wikidataAncestors(q) {
  const r = await sparql(`SELECT ?s ?a ?aLabel ?born ?died ?mgp ?idref ?thesis WHERE {
    wd:${q} wdt:P184* ?s . ?s wdt:P184 ?a .
    OPTIONAL { ?a wdt:P569 ?born } OPTIONAL { ?a wdt:P570 ?died }
    OPTIONAL { ?a wdt:P549 ?mgp } OPTIONAL { ?a wdt:P269 ?idref }
    SERVICE wikibase:label { bd:serviceParam wikibase:language "fr,en,mul,de,it,es". }
  } LIMIT 3000`);
  const rows = r?.results?.bindings || [];
  return rows.map(b => ({
    student: qid(val(b, 's')),
    advisor: qid(val(b, 'a')),
    label: val(b, 'aLabel'),
    born: yearOf(val(b, 'born')),
    died: yearOf(val(b, 'died')),
    mgp: val(b, 'mgp'),
    idref: val(b, 'idref'),
  }));
}

// Encadrants déclarés sur Wikidata (P184 « directeur de thèse », qui inclut souvent
// les co-encadrants) pour une liste de personnes identifiées par IdRef (P269).
// Retourne Map idref -> { qid, advisors: [{ qid, label, idref }] }.
export async function wikidataAdvisorsByIdref(idrefs) {
  const out = new Map();
  const list = [...new Set(idrefs)].filter(x => /^\d{8}[\dX]$/i.test(x));
  for (let i = 0; i < list.length; i += 60) {
    const chunk = list.slice(i, i + 60);
    const r = await sparql(`SELECT ?idref ?p ?mgp ?adv ?advLabel ?advIdref WHERE {
      VALUES ?idref { ${chunk.map(x => `"${x}"`).join(' ')} }
      ?p wdt:P269 ?idref .
      OPTIONAL { ?p wdt:P549 ?mgp }
      OPTIONAL { ?p wdt:P184 ?adv .
        OPTIONAL { ?adv wdt:P269 ?advIdref }
        OPTIONAL { ?adv rdfs:label ?advLabel . FILTER(LANG(?advLabel) = "fr") }
        OPTIONAL { ?adv rdfs:label ?enLabel . FILTER(LANG(?enLabel) = "en") }
        OPTIONAL { ?adv rdfs:label ?mulLabel . FILTER(LANG(?mulLabel) = "mul") } }
      BIND(COALESCE(?advLabel, ?enLabel, ?mulLabel) AS ?advLabel2)
    } LIMIT 2000`);
    for (const b of r?.results?.bindings || []) {
      const id = val(b, 'idref');
      const cur = out.get(id) || { qid: qid(val(b, 'p')), mgp: val(b, 'mgp'), advisors: [] };
      const a = qid(val(b, 'adv'));
      if (a && !cur.advisors.some(x => x.qid === a)) cur.advisors.push({ qid: a, label: val(b, 'advLabel2') || val(b, 'advLabel') || a, idref: val(b, 'advIdref') });
      out.set(id, cur);
    }
  }
  return out;
}

// Informations de base d'une entité (pour la personne de départ).
export async function wikidataInfo(q) {
  const r = await sparql(`SELECT ?born ?died ?mgp WHERE {
    OPTIONAL { wd:${q} wdt:P569 ?born } OPTIONAL { wd:${q} wdt:P570 ?died } OPTIONAL { wd:${q} wdt:P549 ?mgp }
  } LIMIT 1`);
  const b = r?.results?.bindings?.[0] || {};
  return { born: yearOf(val(b, 'born')), died: yearOf(val(b, 'died')), mgp: val(b, 'mgp') };
}

// ---------- DataCite : thèses à DOI (monde entier) avec leurs encadrants déclarés ----------
// Les établissements qui attribuent un DOI à leurs thèses y déclarent le ou les encadrants
// (contributorType « Supervisor »). Source institutionnelle, interrogeable directement (CORS).
const DATACITE = 'https://api.datacite.org/dois';
const limitDc = limiter(2);
const firstToken = s => norm(s).split(/[\s\-.]+/).filter(Boolean)[0] || '';
const NOT_DOCTORAL = /master|bachelor|licen|maestr|m[ée]moire|diplom|magister|undergrad|msc|m\.sc|mphil/i;

export async function dataciteDissertations(nom, prenom) {
  const fam = (nom || '').replace(/["\\]/g, '').trim();
  const giv = firstToken(prenom).replace(/[^a-z]/g, '');
  if (!fam || !giv) return [];
  // variantes avec et sans accents (les dépôts n'écrivent pas tous les noms de la même façon)
  const fams = [...new Set([fam, stripAccents(fam)])].map(f => `creators.familyName:"${f}"`).join(' OR ');
  const givAcc = (prenom || '').trim().split(/[\s\-.]+/)[0].toLowerCase().replace(/[^\p{L}]/gu, '');
  const givs = [...new Set([giv, givAcc].filter(Boolean))].map(x => `creators.givenName:${x}*`).join(' OR ');
  const q = `types.resourceTypeGeneral:Dissertation AND contributors.contributorType:Supervisor AND (${fams}) AND (${givs})`;
  const r = await memo('dc:' + q, () => cachedJSON('dc:' + q, () => limitDc(() => getJSON(`${DATACITE}?query=${encodeURIComponent(q)}&page[size]=25`))));
  const out = [];
  for (const d of r?.data || []) {
    const a = d.attributes || {};
    if (NOT_DOCTORAL.test(a.types?.resourceType || '')) continue;
    const creator = (a.creators || []).find(c => nameKey(c.familyName || '') === nameKey(fam) && firstToken(c.givenName || '') .startsWith(giv));
    if (!creator) continue;
    const orcidOf = p => (p.nameIdentifiers || []).find(x => /orcid/i.test(x.nameIdentifierScheme || ''))?.nameIdentifier?.trim().replace(/^https?:\/\/orcid.org\//, '') || null;
    const supervisors = (a.contributors || []).filter(c => c.contributorType === 'Supervisor' && (c.familyName || c.name))
      .map(c => {
        let family = c.familyName, given = c.givenName;
        if (!family && c.name?.includes(',')) [family, given] = c.name.split(',').map(x => x.trim());
        return { family: (family || c.name || '').trim(), given: (given || '').trim(), orcid: orcidOf(c) };
      });
    if (!supervisors.length) continue;
    out.push({
      doi: d.id, titre: a.titles?.[0]?.title || '', year: +a.publicationYear || null,
      publisher: typeof a.publisher === 'string' ? a.publisher : a.publisher?.name || '',
      orcid: orcidOf(creator), supervisors,
    });
  }
  return out;
}

// Thèses à DOI dont la personne est déclarée encadrante (Supervisor), avec leur auteur.
export async function dataciteSupervised(nom, prenom) {
  const fam = (nom || '').replace(/["\\]/g, '').trim();
  const giv = firstToken(prenom).replace(/[^a-z]/g, '');
  if (!fam || !giv) return [];
  const fams = [...new Set([fam, stripAccents(fam)])].map(f => `contributors.familyName:"${f}"`).join(' OR ');
  const q = `types.resourceTypeGeneral:Dissertation AND contributors.contributorType:Supervisor AND (${fams})`;
  const r = await memo('dcs:' + q, () => cachedJSON('dcs:' + q, () => limitDc(() => getJSON(`${DATACITE}?query=${encodeURIComponent(q)}&page[size]=100`))));
  const out = [];
  for (const d of r?.data || []) {
    const a = d.attributes || {};
    if (NOT_DOCTORAL.test(a.types?.resourceType || '')) continue;
    const sup = (a.contributors || []).find(c => c.contributorType === 'Supervisor' && (() => {
      let family = c.familyName, given = c.givenName;
      if (!family && c.name?.includes(',')) [family, given] = c.name.split(',').map(x => x.trim());
      return nameKey(family || '') === nameKey(fam) && firstToken(given || '').startsWith(giv);
    })());
    const author = (a.creators || [])[0];
    if (!sup || !author) continue;
    let family = author.familyName, given = author.givenName;
    if (!family && author.name?.includes(',')) [family, given] = author.name.split(',').map(x => x.trim());
    if (!family) continue;
    out.push({ doi: d.id, titre: a.titles?.[0]?.title || '', year: +a.publicationYear || null,
      publisher: typeof a.publisher === 'string' ? a.publisher : a.publisher?.name || '',
      author: { family: family.trim(), given: (given || '').trim() } });
  }
  return out;
}

// ---------- Mathematics Genealogy Project (via le serveur public de Geneagrapher) ----------
// Base de référence pour les mathématiques, la physique et l'astronomie. On l'interroge
// seulement pour des personnes dont l'identifiant MGP est connu (Wikidata P549).
export function mgpAncestors(mgpId, opts = {}) { return mgpGraph(mgpId, 'up', opts); }
// Toute la descendance MGP d'une personne (fiches : nom, établissement, année, élèves).
export function mgpDescendants(mgpId, opts = {}) { return mgpGraph(mgpId, 'down', opts); }

function mgpGraph(mgpId, dir, { timeout = 120000, onProgress } = {}) {
  const key = (dir === 'up' ? 'mgp:' : 'mgpd:') + mgpId;
  if (MOCK) return Promise.resolve(MOCK(key));
  const stored = storeGet(key);
  if (stored) return Promise.resolve(stored);
  return memo(key, () => new Promise((resolve, reject) => {
    let ws;
    const t = setTimeout(() => { try { ws.close(); } catch { /* fermé */ } reject(new Error('MGP ne répond pas')); }, timeout);
    try { ws = new WebSocket('wss://ggrphr.davidalber.net'); } catch (e) { clearTimeout(t); reject(e); return; }
    ws.onopen = () => ws.send(JSON.stringify({
      kind: 'build-graph', options: { reportingCallback: !!onProgress },
      startNodes: [{ recordId: +mgpId, getAdvisors: dir === 'up', getDescendants: dir === 'down' }],
    }));
    ws.onmessage = ev => {
      let res; try { res = JSON.parse(ev.data); } catch { return; }
      if (res.kind === 'progress') { onProgress?.(res.payload?.done || 0); return; }
      if (res.kind !== 'graph') return;
      clearTimeout(t); ws.close();
      const p = res.payload || {};
      storeSet(key, p.nodes || p);
      resolve(p.nodes || p);
    };
    ws.onerror = () => { clearTimeout(t); reject(new Error('MGP injoignable')); };
  }));
}

// ---------- Wikidata : recherche de personnes hors theses.fr (savants anciens, étrangers) ----------
// API d'entités (rapide), filtrée sur les humains ayant une information de filiation académique.
const WD_API = 'https://www.wikidata.org/w/api.php';
const claimVal = (e, p) => e.claims?.[p]?.[0]?.mainsnak?.datavalue?.value;
function entityInfo(e) {
  const label = e.labels?.fr?.value || e.labels?.en?.value || e.labels?.mul?.value || Object.values(e.labels || {})[0]?.value || e.id;
  const time = v => yearOf(v?.time);
  return {
    qid: e.id, label, description: e.descriptions?.fr?.value || e.descriptions?.en?.value || '',
    human: (e.claims?.P31 || []).some(c => c.mainsnak?.datavalue?.value?.id === 'Q5'),
    academic: !!(e.claims?.P184 || e.claims?.P185 || e.claims?.P549 || e.claims?.P1066),
    born: time(claimVal(e, 'P569')), died: time(claimVal(e, 'P570')),
    mgp: claimVal(e, 'P549') || null, idref: claimVal(e, 'P269') || null,
    sitelinks: Object.keys(e.sitelinks || {}).filter(k => /wiki$/.test(k) && !/^(commons|species|meta|wikidata)wiki$/.test(k)).length,
    aliases: [...(e.aliases?.fr || []), ...(e.aliases?.en || [])].map(a => a.value),
  };
}
export async function wikidataEntities(qids) {
  if (!qids.length) return [];
  const url = `${WD_API}?action=wbgetentities&ids=${qids.join('|')}&props=labels|descriptions|claims|aliases|sitelinks&languages=fr|en|mul&format=json&origin=*`;
  const r = await memo('wde:' + qids.join('|'), () => getJSON(url));
  return Object.values(r?.entities || {}).filter(e => !e.missing).map(entityInfo);
}
export async function wikidataSearchPersons(q, limit = 4) {
  // recherche plein texte limitée aux êtres humains : tolère les fautes de frappe et classe
  // les personnes connues en premier (« newton » → Isaac Newton)
  const sr = `${q.replace(/["\\]/g, ' ')} haswbstatement:P31=Q5`;
  const url = `${WD_API}?action=query&list=search&srsearch=${encodeURIComponent(sr)}&srnamespace=0&srlimit=15&format=json&origin=*`;
  // + recherche par début de libellé, pour un nom en cours de frappe (« Isaac New »)
  const urlPrefix = `${WD_API}?action=wbsearchentities&search=${encodeURIComponent(q)}&language=fr&uselang=fr&type=item&limit=15&format=json&origin=*`;
  const [r, rp] = await Promise.all([
    memo('wds:' + q, () => getJSON(url)).catch(() => null),
    memo('wdp:' + q, () => getJSON(urlPrefix)).catch(() => null),
  ]);
  const ids = [...new Set([...(r?.query?.search || []).map(x => x.title), ...(rp?.search || []).map(x => x.id)])].filter(t => /^Q\d+$/.test(t)).slice(0, 40);
  const infos = await wikidataEntities(ids).catch(() => []);
  const byId = new Map(infos.map(i => [i.qid, i]));
  return ids.map(id => byId.get(id)).filter(i => i && i.human && i.academic).slice(0, limit);
}

// ---------- Grands noms : grands prix et objets scientifiques portant leur nom (Wikidata) ----------
// Prix retenus (identifiants vérifiés), du plus prestigieux au moins prestigieux pour le badge.
export const AWARDS = [
  ['Q38104', 'Nobel', 'prix Nobel de physique'], ['Q44585', 'Nobel', 'prix Nobel de chimie'],
  ['Q80061', 'Nobel', 'prix Nobel de physiologie ou médecine'], ['Q47170', 'Nobel', "prix Nobel d'économie"],
  ['Q37922', 'Nobel', 'prix Nobel de littérature'], ['Q35637', 'Nobel', 'prix Nobel de la paix'],
  ['Q28835', 'Fields', 'médaille Fields'], ['Q188184', 'Abel', 'prix Abel'], ['Q185667', 'Turing', 'prix Turing'],
  ['Q915604', 'Wolf', 'prix Wolf de mathématiques'], ['Q845333', 'Wolf', 'prix Wolf de physique'],
  ['Q583069', 'Crafoord', 'prix Crafoord'], ['Q57232995', 'Crafoord', 'prix Crafoord en astronomie'], ['Q57233027', 'Crafoord', 'prix Crafoord en géosciences'],
  ['Q584250', 'Shaw', 'prix Shaw'], ['Q57232945', 'Shaw', 'prix Shaw en astronomie'], ['Q57202753', 'Shaw', 'prix Shaw en sciences de la vie'],
  ['Q658444', 'Kyoto', 'prix Kyoto'], ['Q1957671', 'Or CNRS', "médaille d'or du CNRS"], ['Q330957', 'Bruce', 'médaille Bruce'],
];
// Types d'objets « à son nom » (et leurs sous-types sur deux niveaux) : théorème, lemme,
// conjecture, équation, loi scientifique, concept ou objet mathématique, unité de mesure,
// constante physique, phénomène physique, théorie, modèle, expérience, loi de probabilité,
// fonction, nombre, suite d'entiers, inégalité, problème mathématique, paradoxe.
const EPONYM_TYPES = ['Q65943', 'Q207505', 'Q319141', 'Q11345', 'Q408891', 'Q24034552', 'Q246672', 'Q47574',
  'Q173227', 'Q1293220', 'Q3239681', 'Q193946', 'Q101965', 'Q200726', 'Q11348', 'Q11563', 'Q2297602', 'Q28113351', 'Q1166625', 'Q483372'];
// Notoriété : article Wikipédia dans au moins autant de langues
export const FAME_SITELINKS = 30;

// Identifiants Wikidata des personnes connues par leur identifiant du Mathematics Genealogy Project.
export async function qidsForMgp(mgpIds) {
  return qidsByStatement('P549', [...new Set(mgpIds.map(String))].filter(x => /^\d+$/.test(x)));
}

// Identifiants Wikidata des personnes connues par leur identifiant IdRef.
export async function qidsForIdrefs(idrefs) {
  return qidsByStatement('P269', [...new Set(idrefs)].filter(x => /^\d{8}[\dX]$/i.test(x)));
}

// ---- Accès rapide à Wikidata par l'API (recherche « haswbstatement » + entités),
// bien plus rapide et fiable que le service SPARQL pour ces recherches simples.
const claimVals = (e, p) => (e?.claims?.[p] || []).map(c => c.mainsnak?.datavalue?.value).filter(v => v != null);
const itemVals = (e, p) => claimVals(e, p).map(v => v.id).filter(Boolean);
async function wdSearchHas(prop, values) {
  const out = new Set();
  for (let i = 0; i < values.length; i += 40) {
    const chunk = values.slice(i, i + 40);
    const sr = 'haswbstatement:' + chunk.map(v => `${prop}=${v}`).join('|');
    for (let offset = 0; offset < 2000;) {
      const url = `${WD_API}?action=query&list=search&srsearch=${encodeURIComponent(sr)}&srlimit=500&sroffset=${offset}&srprop=&format=json&origin=*`;
      const r = await memo('wdh:' + sr + offset, () => limitWd(() => getJSON(url))).catch(() => null);
      for (const x of r?.query?.search || []) out.add(x.title);
      if (r?.continue?.sroffset == null) break;
      offset = r.continue.sroffset;
    }
  }
  return [...out].filter(q => /^Q\d+$/.test(q));
}
async function wdEntities(qids) {
  const out = new Map();
  const list = [...new Set(qids)].filter(q => /^Q\d+$/.test(q));
  await Promise.all(Array.from({ length: Math.ceil(list.length / 50) }, (_, i) => list.slice(i * 50, i * 50 + 50)).map(async chunk => {
    const url = `${WD_API}?action=wbgetentities&ids=${chunk.join('|')}&props=labels|claims&languages=fr|en|mul&format=json&origin=*`;
    const r = await memo('wdc:' + chunk.join('|'), () => limitWd(() => getJSON(url))).catch(() => null);
    for (const e of Object.values(r?.entities || {})) if (!e.missing) out.set(e.id, e);
  }));
  return out;
}
async function qidsByStatement(prop, values) {
  const out = new Map();
  if (!values.length) return out;
  const hits = await wdSearchHas(prop, values);
  const ents = await wdEntities(hits);
  const wanted = new Set(values.map(v => String(v).toUpperCase()));
  for (const e of ents.values()) {
    for (const v of claimVals(e, prop)) if (wanted.has(String(v).toUpperCase()) && !out.has(v)) out.set(v, e.id);
  }
  return out;
}

// Doctorants déclarés sur Wikidata (P184 inverse et P185 « doctorant ») de plusieurs personnes.
// Retourne [{ advisor, student, label, born, died, mgp, idref }].
export async function wikidataStudents(qids) {
  const list = [...new Set(qids)].filter(q => /^Q\d+$/.test(q));
  if (!list.length) return [];
  const set = new Set(list);
  const [advEnts, viaP184] = await Promise.all([wdEntities(list), wdSearchHas('P184', list)]);
  const byP185 = new Map(); // élève -> encadrants qui le déclarent
  for (const [a, e] of advEnts) for (const st of itemVals(e, 'P185')) {
    if (!byP185.has(st)) byP185.set(st, new Set());
    byP185.get(st).add(a);
  }
  const studs = await wdEntities([...viaP184, ...byP185.keys()]);
  const out = [];
  for (const [st, e] of studs) {
    const advisors = new Set([...itemVals(e, 'P184').filter(a => set.has(a)), ...(byP185.get(st) || [])]);
    if (!advisors.size) continue;
    const label = e.labels?.fr?.value || e.labels?.en?.value || e.labels?.mul?.value || Object.values(e.labels || {})[0]?.value || st;
    const born = yearOf(claimVals(e, 'P569')[0]?.time), died = yearOf(claimVals(e, 'P570')[0]?.time);
    const mgp = claimVals(e, 'P549')[0] || null, idref = claimVals(e, 'P269')[0] || null;
    for (const a of advisors) out.push({ advisor: a, student: st, label, born, died, mgp, idref });
  }
  return out;
}

export async function wikidataFame(qids) {
  const out = new Map();
  const list = [...new Set(qids)].filter(q => /^Q\d+$/.test(q));
  const rank = new Map(AWARDS.map((a, i) => [a[0], i]));
  for (const q of list) out.set(q, { awards: [], eponyms: 0, examples: [], sitelinks: 0 });
  const chunks = Array.from({ length: Math.ceil(list.length / 25) }, (_, i) => list.slice(i * 25, i * 25 + 25));
  await Promise.all(chunks.map(async chunk => {
    const values = chunk.map(q => 'wd:' + q).join(' ');
    const [aw, ep, sl] = await Promise.all([
      sparql(`SELECT ?p ?award ?year WHERE { VALUES ?p { ${values} } VALUES ?award { ${AWARDS.map(a => 'wd:' + a[0]).join(' ')} }
        ?p p:P166 ?st . ?st ps:P166 ?award . OPTIONAL { ?st pq:P585 ?d BIND(YEAR(?d) AS ?year) } }`).catch(() => null),
      sparql(`SELECT ?p (COUNT(DISTINCT ?x) AS ?n) (GROUP_CONCAT(DISTINCT ?lab; separator="|") AS ?ex) WHERE {
        VALUES ?p { ${values} } ?x wdt:P138 ?p .
        FILTER EXISTS { ?x wdt:P31/wdt:P279?/wdt:P279? ?t . VALUES ?t { ${EPONYM_TYPES.map(t => 'wd:' + t).join(' ')} } }
        OPTIONAL { ?x rdfs:label ?lab . FILTER(LANG(?lab) = "fr") } } GROUP BY ?p`).catch(() => null),
      sparql(`SELECT ?p ?sl WHERE { VALUES ?p { ${values} } ?p wikibase:sitelinks ?sl }`).catch(() => null),
    ]);
    for (const b of aw?.results?.bindings || []) {
      const p = qid(val(b, 'p')), a = qid(val(b, 'award'));
      const def = AWARDS.find(x => x[0] === a);
      const f = out.get(p);
      if (f && def && !f.awards.some(x => x.qid === a)) f.awards.push({ qid: a, short: def[1], label: def[2], year: val(b, 'year') ? +val(b, 'year') : null });
    }
    for (const b of ep?.results?.bindings || []) {
      const f = out.get(qid(val(b, 'p')));
      if (!f) continue;
      f.eponyms = +val(b, 'n') || 0;
      f.examples = (val(b, 'ex') || '').split('|').filter(Boolean).slice(0, 8);
    }
    for (const b of sl?.results?.bindings || []) {
      const f = out.get(qid(val(b, 'p')));
      if (f) f.sitelinks = +val(b, 'sl') || 0;
    }
  }));
  for (const f of out.values()) f.awards.sort((x, y) => rank.get(x.qid) - rank.get(y.qid));
  return out;
}

// ---------- Sudoc / IdRef : thèses antérieures à theses.fr (avant 1985, thèses d'État, 3e cycle) ----------
// Le service « references » d'IdRef liste les notices Sudoc liées à une personne avec son rôle
// (auteur, directeur de thèse…) ; la notice Sudoc (UNIMARC) donne la thèse (zone 328) et ses
// directeurs (zones 70X, code de fonction 727). Les deux services acceptent CORS.
const IDREF_REFS = 'https://www.idref.fr/services/references/';
const SUDOC = 'https://www.sudoc.fr/';
const limitAbes = limiter(4);
const YEAR_RE = /\b(1[5-9]\d\d|20\d\d)\b/;
const ppnRe = /^\d{8}[\dX]$/i;

async function getText(url) {
  if (MOCK) return MOCK(url);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 20000);
  try {
    const r = await fetch(url, { signal: ctrl.signal });
    return r.ok ? r.text() : null;
  } catch { return null; } finally { clearTimeout(timer); }
}

const citTitle = c => (c || '').split(' / ')[0].trim();
const citYear = c => { const m = (c || '').match(/(1[5-9]\d\d|20\d\d)(?!.*\b(1[5-9]\d\d|20\d\d)\b)/); return m ? +m[1] : null; };
// Notice qui ressemble à une thèse (document non publié, atelier de reproduction, mention de direction)
const THESIS_HINT = /sous la dir|dirig[ée]+ par|\[dir|directeur de th|th[èe]se|atelier national de reproduction|\[s\.\s?n\.\]|\[éditeur inconnu\]|\/\s+,\s/i;
const DIRECTION_HINT = /sous la dir|dirig[ée]+ par|\[dir|directeur de th|direction/i;

// Notices Sudoc d'une personne, réduites à ce qui sert ici (mise en cache 7 jours).
export function idrefReferences(ppn) {
  if (!ppnRe.test(ppn)) return Promise.resolve({ aut: [], ths: [] });
  return memo('refs:' + ppn, () => cachedJSON('refs:' + ppn, () => limitAbes(async () => {
    const txt = await getText(IDREF_REFS + ppn + '.json');
    if (!txt) throw new Error('IdRef indisponible'); // pas mis en cache
    let j; try { j = JSON.parse(txt); } catch { return { aut: [], ths: [] }; }
    const roles = [].concat(j?.sudoc?.result?.role || []);
    const pick = code => roles.filter(r => r.marc21Code === code).flatMap(r => [].concat(r.doc || []))
      .filter(d => d.referentiel === 'sudoc' && d.ppn).map(d => ({ ppn: d.ppn, c: d.citation || '' }));
    return {
      aut: pick('aut').filter(d => THESIS_HINT.test(d.c)),
      ths: pick('ths').filter(d => !/pr[ée]sident du jury|rapporteur/i.test(d.c)),
    };
  }))).catch(() => ({ aut: [], ths: [] }));
}

function parseSudoc(xml, ppn) {
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const fields = tag => [...doc.querySelectorAll(`datafield[tag="${tag}"]`)];
  const sub = (d, c) => d ? [...d.querySelectorAll(`subfield[code="${c}"]`)].map(x => x.textContent.trim()) : [];
  const f328 = fields('328')[0];
  const people = [];
  for (const tag of ['700', '701', '702']) {
    for (const d of fields(tag)) {
      people.push({ ppn: sub(d, '3')[0] || null, nom: prettyName(sub(d, 'a')[0] || ''), prenom: prettyName(sub(d, 'b')[0] || ''), roles: sub(d, '4') });
    }
  }
  const yearSrc = [sub(f328, 'd')[0], sub(fields('210')[0], 'd')[0], sub(fields('214')[0], 'd')[0], (sub(fields('100')[0], 'a')[0] || '').slice(9, 13)];
  const year = yearSrc.map(s => (s || '').match(YEAR_RE)?.[1]).find(Boolean);
  return {
    ppn,
    titre: sub(fields('200')[0], 'a')[0] || '',
    these: !!f328,
    type: sub(f328, 'b')[0] || '',
    discipline: sub(f328, 'c')[0] || '',
    etab: sub(f328, 'e')[0] || '',
    year: year ? +year : null,
    auteurs: people.filter(p => p.roles.includes('070')),
    directeurs: people.filter(p => p.roles.includes('727')),
  };
}

// Notice Sudoc (mise en cache 7 jours).
export function sudocRecord(ppn) {
  return memo('sudoc:' + ppn, () => cachedJSON('sudoc:' + ppn, () => limitAbes(async () => {
    const xml = await getText(SUDOC + ppn + '.xml');
    return xml ? parseSudoc(xml, ppn) : null;
  }))).catch(() => null);
}

// Thèses d'une personne connues du Sudoc (avec leurs directeurs quand la notice les nomme).
export async function sudocOwnTheses(ppn) {
  const { aut } = await idrefReferences(ppn);
  const cands = [...aut].sort((a, b) => (DIRECTION_HINT.test(b.c) - DIRECTION_HINT.test(a.c)) || ((citYear(a.c) || 9999) - (citYear(b.c) || 9999))).slice(0, 6);
  const recs = (await Promise.all(cands.map(d => sudocRecord(d.ppn)))).filter(r => r?.these && r.auteurs.some(a => a.ppn === ppn));
  // une même thèse peut avoir plusieurs notices (original, reproduction) : on regroupe par titre
  const byTitle = new Map();
  for (const r of recs) {
    const k = norm(r.titre).replace(/[^a-z0-9]+/g, ' ').trim();
    const cur = byTitle.get(k);
    if (!cur || (!cur.directeurs.length && r.directeurs.length)) byTitle.set(k, r);
  }
  return [...byTitle.values()].sort((a, b) => (a.year || 9999) - (b.year || 9999));
}

// Thèses dirigées par une personne d'après le Sudoc. `knownTitles` : titres déjà connus (theses.fr).
export async function sudocDirectedTheses(ppn, knownTitles = new Set(), max = 40) {
  const { ths } = await idrefReferences(ppn);
  const key = t => norm(t).replace(/[^a-z0-9]+/g, ' ').trim();
  const groups = new Map();
  for (const d of ths) {
    const k = key(citTitle(d.c));
    if (!k || knownTitles.has(k)) continue;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(d);
  }
  const out = [];
  await Promise.all([...groups.values()].slice(0, max).map(async list => {
    for (const d of list.slice(0, 2)) {
      const r = await sudocRecord(d.ppn);
      if (r && r.directeurs.some(x => x.ppn === ppn) && r.auteurs.length) { out.push(r); return; }
    }
  }));
  return out.sort((a, b) => (a.year || 9999) - (b.year || 9999));
}

// Nom d'une personne d'après sa notice IdRef.
export function idrefName(ppn) {
  return memo('idn:' + ppn, async () => {
    const data = await jsonp(`${IDREF_SOLR}?q=${encodeURIComponent('ppn_z:' + ppn)}&fl=ppn_z,affcourt_z,nom_s,prenom_s&rows=1&wt=json`).catch(() => null);
    const d = data?.response?.docs?.[0];
    if (!d) return null;
    const [nom, rest = ''] = (d.affcourt_z || '').split(',');
    return { nom: (nom || '').trim(), prenom: rest.replace(/\(.*$/, '').trim(), label: d.affcourt_z || '' };
  });
}

// ---------- Archives : liens d'encadrement relevés à la main dans des documents d'archives ----------
// (notices de titres et travaux, hommages publiés par les observatoires…), chacun avec sa source.
export function archives() {
  return memo('archives', async () => {
    try { return await (await fetch('data/archives.json?v=50')).json(); } catch { return { sources: {}, liens: [] }; }
  });
}
