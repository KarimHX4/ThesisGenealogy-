// Mise en page d'un graphe orienté acyclique par générations (Sugiyama simplifié).
// Les nœuds portent un champ `gen` (entier, négatif = ancêtres, positif = descendants).
// Les doctorants « feuilles » nombreux d'un même directeur sont rangés en grille sous lui,
// pour éviter des rangées de plusieurs milliers de pixels.
// Retourne pour chaque nœud ses coordonnées x, y (centre).

export const NODE_W = 216;
export const NODE_H = 66;
const GAP_X = 26;
const GAP_Y = 74;
const SUB_GAP = 14;    // écart vertical entre les lignes d'une grille
const PACK_MIN = 7;    // au-delà de ce nombre de feuilles, on range en grille
const PACK_COLS = 5;   // colonnes d'une grille

export function layout(nodes, edges) {
  const byId = new Map(nodes.map(n => [n.id, n]));
  const parents = new Map(nodes.map(n => [n.id, []]));
  const children = new Map(nodes.map(n => [n.id, []]));
  for (const e of edges) {
    if (!byId.has(e.to) || !byId.has(e.from)) continue;
    parents.get(e.to).push(e.from);
    children.get(e.from).push(e.to);
  }

  // ---- regroupement des feuilles (un seul parent, pas d'enfant, génération suivante)
  const packs = new Map(); // parentId -> [leaf ids]
  const packedOf = new Map(); // leafId -> parentId
  for (const n of nodes) {
    const kids = children.get(n.id).filter(k => {
      const c = byId.get(k);
      return c.gen === n.gen + 1 && c.gen > 0 && parents.get(k).length === 1 && !children.get(k).length;
    });
    if (kids.length >= PACK_MIN) { packs.set(n.id, kids); kids.forEach(k => packedOf.set(k, n.id)); }
  }

  // ---- éléments à placer : nœuds ordinaires et blocs (une grille = un élément)
  const items = new Map(); // id -> {id, gen, w, rows, members}
  for (const n of nodes) {
    if (packedOf.has(n.id)) continue;
    items.set(n.id, { id: n.id, gen: n.gen, w: n.w || NODE_W, rows: 1 });
  }
  for (const [pid, kids] of packs) {
    const cols = Math.min(PACK_COLS, kids.length);
    const colW = Math.max(...kids.map(k => byId.get(k).w || NODE_W)); // largeur d'une colonne : la carte la plus large
    items.set('pack:' + pid, {
      id: 'pack:' + pid, gen: byId.get(pid).gen + 1, colW,
      w: cols * colW + (cols - 1) * GAP_X, rows: Math.ceil(kids.length / cols), cols, members: kids, parent: pid,
    });
  }
  const iParents = new Map([...items.keys()].map(k => [k, []]));
  const iChildren = new Map([...items.keys()].map(k => [k, []]));
  const key = id => (packedOf.has(id) ? 'pack:' + packedOf.get(id) : id);
  for (const e of edges) {
    if (!byId.has(e.to) || !byId.has(e.from)) continue;
    const a = key(e.from), b = key(e.to);
    if (!iChildren.get(a).includes(b)) iChildren.get(a).push(b);
    if (!iParents.get(b).includes(a)) iParents.get(b).push(a);
  }

  const byGen = new Map();
  for (const it of items.values()) {
    if (!byGen.has(it.gen)) byGen.set(it.gen, []);
    byGen.get(it.gen).push(it);
  }
  const gens = [...byGen.keys()].sort((a, b) => a - b);

  // ---- ordre dans chaque génération : barycentres, balayages alternés
  const order = new Map();
  for (const g of gens) byGen.get(g).forEach((it, i) => order.set(it.id, i));
  const bary = (id, nbrs) => {
    const l = nbrs.get(id);
    if (!l.length) return order.get(id);
    return l.reduce((s, x) => s + order.get(x), 0) / l.length;
  };
  for (let it = 0; it < 6; it++) {
    const seq = it % 2 ? [...gens].reverse() : gens;
    for (const g of seq) {
      const nbrs = it % 2 ? iChildren : iParents;
      const layer = byGen.get(g);
      const keys = new Map(layer.map(x => [x.id, bary(x.id, nbrs)]));
      layer.sort((a, b) => keys.get(a.id) - keys.get(b.id) || order.get(a.id) - order.get(b.id));
      layer.forEach((x, i) => order.set(x.id, i));
    }
  }

  // ---- positions horizontales (largeurs variables)
  const pos = new Map();
  for (const g of gens) {
    const layer = byGen.get(g);
    let x = 0;
    layer.forEach(it => { pos.set(it.id, x + it.w / 2); x += it.w + GAP_X; });
    const shift = (x - GAP_X) / 2;
    layer.forEach(it => pos.set(it.id, pos.get(it.id) - shift));
  }
  const settle = (layer, nbrs) => {
    const want = layer.map(it => {
      const l = nbrs.get(it.id);
      return l.length ? l.reduce((s, x) => s + pos.get(x), 0) / l.length : pos.get(it.id);
    });
    const xs = want.slice();
    const gap = i => (layer[i - 1].w + layer[i].w) / 2 + GAP_X;
    for (let i = 1; i < xs.length; i++) xs[i] = Math.max(xs[i], xs[i - 1] + gap(i));
    for (let i = xs.length - 2; i >= 0; i--) xs[i] = Math.min(xs[i], xs[i + 1] - gap(i + 1));
    const shift = (want.reduce((a, b) => a + b, 0) - xs.reduce((a, b) => a + b, 0)) / xs.length;
    layer.forEach((it, i) => pos.set(it.id, xs[i] + shift));
  };
  for (let it = 0; it < 4; it++) {
    for (const g of gens) settle(byGen.get(g), iParents);
    for (const g of [...gens].reverse()) settle(byGen.get(g), iChildren);
  }

  // ---- positions verticales : hauteur de chaque génération selon ses grilles
  const band = g => {
    const rows = Math.max(1, ...byGen.get(g).map(it => it.rows));
    return rows * NODE_H + (rows - 1) * SUB_GAP;
  };
  const top = new Map();
  const g0 = gens.includes(0) ? 0 : gens[0];
  top.set(g0, -NODE_H / 2);
  for (let i = gens.indexOf(g0) + 1; i < gens.length; i++) top.set(gens[i], top.get(gens[i - 1]) + band(gens[i - 1]) + GAP_Y);
  for (let i = gens.indexOf(g0) - 1; i >= 0; i--) top.set(gens[i], top.get(gens[i + 1]) - GAP_Y - band(gens[i]));

  const out = new Map();
  for (const it of items.values()) {
    const t = top.get(it.gen);
    if (!it.members) { out.set(it.id, { x: pos.get(it.id), y: t + NODE_H / 2, w: it.w }); continue; }
    const x0 = pos.get(it.id) - it.w / 2;
    it.members.forEach((m, i) => {
      const c = i % it.cols, r = Math.floor(i / it.cols);
      out.set(m, { x: x0 + c * (it.colW + GAP_X) + it.colW / 2, y: t + NODE_H / 2 + r * (NODE_H + SUB_GAP), w: byId.get(m).w || NODE_W, packed: true, row: r });
    });
  }
  return out;
}

export function bounds(positions) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const { x, y, w = NODE_W } of positions.values()) {
    x0 = Math.min(x0, x - w / 2); x1 = Math.max(x1, x + w / 2);
    y0 = Math.min(y0, y - NODE_H / 2); y1 = Math.max(y1, y + NODE_H / 2);
  }
  if (!isFinite(x0)) return { x0: 0, y0: 0, x1: 0, y1: 0 };
  return { x0, y0, x1, y1 };
}
