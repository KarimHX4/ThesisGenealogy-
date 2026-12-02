// Mise en page d'un graphe orienté acyclique par générations (Sugiyama simplifié).
// Les nœuds portent un champ `gen` (entier, négatif = ancêtres, positif = descendants).
// Retourne pour chaque nœud ses coordonnées x, y (centre).

export const NODE_W = 216;
export const NODE_H = 66;
const GAP_X = 26;
const GAP_Y = 74;

export function layout(nodes, edges) {
  const byGen = new Map();
  for (const n of nodes) {
    if (!byGen.has(n.gen)) byGen.set(n.gen, []);
    byGen.get(n.gen).push(n);
  }
  const gens = [...byGen.keys()].sort((a, b) => a - b);
  const parents = new Map(nodes.map(n => [n.id, []]));
  const children = new Map(nodes.map(n => [n.id, []]));
  for (const e of edges) {
    if (!parents.has(e.to) || !children.has(e.from)) continue;
    parents.get(e.to).push(e.from);
    children.get(e.from).push(e.to);
  }

  // Ordre initial : ordre d'insertion (découverte en largeur).
  const order = new Map();
  for (const g of gens) byGen.get(g).forEach((n, i) => order.set(n.id, i));

  const bary = (id, nbrs) => {
    const l = nbrs.get(id).filter(x => order.has(x));
    if (!l.length) return order.get(id);
    return l.reduce((s, x) => s + order.get(x), 0) / l.length;
  };

  // Balayages alternés pour réduire les croisements.
  for (let it = 0; it < 6; it++) {
    const seq = it % 2 ? [...gens].reverse() : gens;
    for (const g of seq) {
      const nbrs = it % 2 ? children : parents;
      const layer = byGen.get(g);
      const keys = new Map(layer.map(n => [n.id, bary(n.id, nbrs)]));
      layer.sort((a, b) => keys.get(a.id) - keys.get(b.id) || order.get(a.id) - order.get(b.id));
      layer.forEach((n, i) => order.set(n.id, i));
    }
  }

  // Positions horizontales : chaque nœud vise le centre de ses voisins, sans chevauchement.
  const pos = new Map();
  const step = NODE_W + GAP_X;
  for (const g of gens) {
    const layer = byGen.get(g);
    const w = (layer.length - 1) * step;
    layer.forEach((n, i) => pos.set(n.id, i * step - w / 2));
  }
  const settle = (layer, nbrs) => {
    const want = layer.map(n => {
      const l = nbrs.get(n.id).filter(x => pos.has(x));
      return l.length ? l.reduce((s, x) => s + pos.get(x), 0) / l.length : pos.get(n.id);
    });
    // Résolution des chevauchements de gauche à droite puis recentrage.
    const xs = want.slice();
    for (let i = 1; i < xs.length; i++) xs[i] = Math.max(xs[i], xs[i - 1] + step);
    for (let i = xs.length - 2; i >= 0; i--) xs[i] = Math.min(xs[i], xs[i + 1] - step);
    const shift = (want.reduce((a, b) => a + b, 0) - xs.reduce((a, b) => a + b, 0)) / xs.length;
    layer.forEach((n, i) => pos.set(n.id, xs[i] + shift));
  };
  for (let it = 0; it < 4; it++) {
    for (const g of gens) settle(byGen.get(g), parents);
    for (const g of [...gens].reverse()) settle(byGen.get(g), children);
  }

  const out = new Map();
  for (const n of nodes) out.set(n.id, { x: pos.get(n.id), y: n.gen * (NODE_H + GAP_Y) });
  return out;
}

export function bounds(positions) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const { x, y } of positions.values()) {
    x0 = Math.min(x0, x - NODE_W / 2); x1 = Math.max(x1, x + NODE_W / 2);
    y0 = Math.min(y0, y - NODE_H / 2); y1 = Math.max(y1, y + NODE_H / 2);
  }
  if (!isFinite(x0)) return { x0: 0, y0: 0, x1: 0, y1: 0 };
  return { x0, y0, x1, y1 };
}
