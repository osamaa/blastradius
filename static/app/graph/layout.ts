/**
 * Deterministic layered force layout.
 *
 * Written here rather than pulled from a library for three reasons: the video
 * needs the same picture on every take, so there must be no randomness and no
 * dependence on input order or on wall-clock time; the layout has to tell a
 * story left to right (teams, people, their work, the epics, the goals), which
 * generic force layouts do not; and it is about 200 lines with zero
 * dependencies.
 *
 * How it works: every kind has a lane (a target x). Inside the lanes a
 * barycentre pass orders nodes next to what they connect to, then a fixed
 * number of force ticks (repulsion, springs along edges, a pull to the lane,
 * collision) relaxes it. All iteration is in sorted-id order and all "random"
 * offsets come from a hash of the node id, so the same graph always gives the
 * same coordinates, bit for bit.
 */

import type { EdgeType, GraphEdge, GraphNode, NodeId, NodeKind, OrgGraph } from '../../../src/engine';

export interface Point {
  x: number;
  y: number;
}

export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface Layout {
  positions: Map<NodeId, Point>;
  bounds: Bounds;
}

/** World-space radius of each node kind. The renderer and the hit-testing use the same numbers. */
export const NODE_RADIUS: Record<NodeKind, number> = {
  team: 26,
  person: 19,
  doc: 17,
  issue: 15,
  epic: 22,
  goal: 30,
};

/**
 * The room a node needs, measured from its centre: half its width (the label is
 * usually wider than the shape), what sticks out above (badges, halos) and what
 * hangs below (a label of up to two lines and a tag). Collision uses these
 * boxes, so labels do not sit on top of each other at the default zoom.
 */
export const NODE_BOX: Record<NodeKind, { halfWidth: number; up: number; down: number }> = {
  team: { halfWidth: 52, up: 24, down: 40 },
  person: { halfWidth: 54, up: 32, down: 54 },
  doc: { halfWidth: 60, up: 28, down: 52 },
  issue: { halfWidth: 34, up: 23, down: 36 },
  epic: { halfWidth: 62, up: 32, down: 58 },
  goal: { halfWidth: 70, up: 38, down: 66 },
};

const LANE_GAP = 225;
/** A lane taller than this is folded into two or more staggered columns. */
const LANE_HEIGHT = 700;
/** Lane order, left to right. Docs sit between the people who write them and the work they describe. */
const LANE: Record<NodeKind, number> = {
  team: 0,
  person: 1,
  doc: 1.95,
  issue: 2.9,
  epic: 4,
  goal: 5,
};
const LANE_PULL: Record<NodeKind, number> = {
  team: 0.22,
  person: 0.16,
  doc: 0.07,
  issue: 0.09,
  epic: 0.16,
  goal: 0.24,
};

/** Rest length and strength of the spring for each edge type. Strength 0 = the edge does not shape the layout. */
const SPRING: Record<EdgeType, { length: number; strength: number }> = {
  member_of: { length: 210, strength: 0.09 },
  assigned_to: { length: 230, strength: 0.07 },
  owned_by: { length: 260, strength: 0.012 },
  contributed_to: { length: 240, strength: 0.01 },
  child_of: { length: 200, strength: 0.11 },
  blocks: { length: 190, strength: 0.018 },
  documents: { length: 230, strength: 0.05 },
  supports: { length: 250, strength: 0.07 },
  owned_by_team: { length: 320, strength: 0 },
};

const TICKS = 420;
const REPULSION = 2600;
const Y_PULL = 0.006;
const DAMPING = 0.58;

/** FNV-1a, mapped to [0, 1). */
export function hash01(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0) / 4294967296;
}

const byId = (a: { id: string }, b: { id: string }): number => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

function emptyBounds(): Bounds {
  return { minX: -400, minY: -260, maxX: 400, maxY: 260 };
}

export function boundsOf(points: Iterable<Point>, margin = 0): Bounds {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  if (!Number.isFinite(minX)) return emptyBounds();
  return { minX: minX - margin, minY: minY - margin, maxX: maxX + margin, maxY: maxY + margin };
}

export interface LayoutOptions {
  /** Fold a lane into staggered columns once it is taller than this. Lower values give a wider, shorter layout. */
  laneHeight?: number;
}

export function computeLayout(graph: OrgGraph | null | undefined, options?: LayoutOptions): Layout {
  const laneHeight = options?.laneHeight && options.laneHeight > 0 ? options.laneHeight : LANE_HEIGHT;
  const nodes: GraphNode[] = (graph?.nodes ?? [])
    .filter((n): n is GraphNode => !!n && typeof n.id === 'string' && n.kind in LANE)
    .slice()
    .sort(byId);
  const n = nodes.length;
  if (n === 0) return { positions: new Map(), bounds: emptyBounds() };

  const at = new Map<NodeId, number>();
  nodes.forEach((node, i) => at.set(node.id, i));

  interface Link {
    a: number;
    b: number;
    length: number;
    strength: number;
  }
  const links: Link[] = [];
  const neighbours: number[][] = nodes.map(() => []);
  const seen = new Set<string>();
  const edges: GraphEdge[] = (graph?.edges ?? []).filter((e): e is GraphEdge => !!e && typeof e.from === 'string' && typeof e.to === 'string').slice().sort(byId);
  for (const edge of edges) {
    const a = at.get(edge.from);
    const b = at.get(edge.to as NodeId);
    const spring = SPRING[edge.type];
    if (a === undefined || b === undefined || a === b || !spring) continue;
    if (spring.strength > 0) {
      links.push({ a, b, length: spring.length, strength: spring.strength });
      // The same pair can be joined by several edges (owner and contributor); order by it once.
      const pair = a < b ? `${a}:${b}` : `${b}:${a}`;
      if (!seen.has(pair)) {
        seen.add(pair);
        neighbours[a]!.push(b);
        neighbours[b]!.push(a);
      }
    }
  }

  // ----- Initial placement: lanes, then barycentre ordering inside each lane.
  const x = new Float64Array(n);
  const y = new Float64Array(n);
  const lanes = new Map<number, number[]>();
  nodes.forEach((node, i) => {
    const lane = LANE[node.kind];
    x[i] = lane * LANE_GAP;
    if (!lanes.has(lane)) lanes.set(lane, []);
    lanes.get(lane)!.push(i);
  });
  const laneKeys = [...lanes.keys()].sort((p, q) => p - q);
  const spacing = (lane: number[]): number => {
    const box = NODE_BOX[nodes[lane[0]!]!.kind];
    return box.up + box.down + 4;
  };
  const spread = (lane: number[], order: number[]): void => {
    const gap = spacing(lane);
    const box = NODE_BOX[nodes[lane[0]!]!.kind];
    // A long lane is folded: neighbours in the order alternate between staggered columns.
    const columns = Math.max(1, Math.ceil((order.length * gap) / laneHeight));
    const step = gap / columns;
    const laneCentre = LANE[nodes[lane[0]!]!.kind] * LANE_GAP;
    order.forEach((i, k) => {
      y[i] = (k - (order.length - 1) / 2) * step;
      x[i] = laneCentre + ((k % columns) - (columns - 1) / 2) * (box.halfWidth * 2 + 8);
    });
  };
  for (const key of laneKeys) {
    const lane = lanes.get(key)!;
    spread(lane, lane);
  }
  for (let sweep = 0; sweep < 6; sweep++) {
    const keys = sweep % 2 === 0 ? laneKeys : [...laneKeys].reverse();
    for (const key of keys) {
      const lane = lanes.get(key)!;
      const score = new Map<number, number>();
      for (const i of lane) {
        const others = neighbours[i]!.filter((j) => LANE[nodes[j]!.kind] !== key);
        const mean = others.length > 0 ? others.reduce((sum, j) => sum + y[j]!, 0) / others.length : y[i]!;
        score.set(i, mean);
      }
      const order = [...lane].sort((p, q) => score.get(p)! - score.get(q)! || byId(nodes[p]!, nodes[q]!));
      spread(lane, order);
    }
  }
  // Each node is pulled towards its own column of the lane.
  const laneX = Array.from(x);
  // A small id-derived nudge so that nodes stacked on one x do not stay perfectly collinear.
  for (let i = 0; i < n; i++) {
    x[i] = x[i]! + (hash01(nodes[i]!.id) - 0.5) * 24;
    y[i] = y[i]! + (hash01(`${nodes[i]!.id}#y`) - 0.5) * 10;
  }

  // ----- Force relaxation.
  const vx = new Float64Array(n);
  const vy = new Float64Array(n);
  const lanePull = nodes.map((node) => LANE_PULL[node.kind]);
  const boxes = nodes.map((node) => NODE_BOX[node.kind]);
  /**
   * Push overlapping boxes apart along the axis where they overlap least. Run a
   * couple of times per tick, and more at the very end so the result is clean.
   */
  const separate = (passes: number): void => {
    for (let pass = 0; pass < passes; pass++) {
      let moved = false;
      for (let i = 0; i < n; i++) {
        for (let j = i + 1; j < n; j++) {
          const dx = x[j]! - x[i]!;
          const dy = y[j]! - y[i]!;
          const overlapX = boxes[i]!.halfWidth + boxes[j]!.halfWidth - Math.abs(dx);
          if (overlapX <= 0) continue;
          // `i` is above `j` when dy > 0: what hangs below i must clear what sticks out above j.
          const need = dy >= 0 ? boxes[i]!.down + boxes[j]!.up : boxes[j]!.down + boxes[i]!.up;
          const overlapY = need - Math.abs(dy);
          if (overlapY <= 0) continue;
          moved = true;
          if (overlapY <= overlapX) {
            const push = (overlapY / 2) * (dy >= 0 ? 1 : -1);
            y[i] = y[i]! - push;
            y[j] = y[j]! + push;
          } else {
            const sign = dx > 0 ? 1 : dx < 0 ? -1 : i < j ? 1 : -1;
            const push = (overlapX / 2) * sign;
            x[i] = x[i]! - push;
            x[j] = x[j]! + push;
          }
        }
      }
      if (!moved) break;
    }
  };
  // Large graphs get fewer ticks so the layout stays well under a second.
  const ticks = n <= 400 ? TICKS : Math.max(90, Math.round((TICKS * 400) / n));
  for (let tick = 0; tick < ticks; tick++) {
    const alpha = Math.pow(1 - tick / ticks, 1.6);
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        let dx = x[j]! - x[i]!;
        let dy = y[j]! - y[i]!;
        let d2 = dx * dx + dy * dy;
        if (d2 < 1) {
          dx = hash01(`${nodes[i]!.id}|${nodes[j]!.id}`) - 0.5;
          dy = hash01(`${nodes[j]!.id}|${nodes[i]!.id}`) - 0.5;
          d2 = 1;
        }
        const d = Math.sqrt(d2);
        const force = (REPULSION * alpha) / d2;
        const fx = (dx / d) * force;
        const fy = (dy / d) * force;
        vx[i] = vx[i]! - fx;
        vy[i] = vy[i]! - fy;
        vx[j] = vx[j]! + fx;
        vy[j] = vy[j]! + fy;
      }
    }
    for (const link of links) {
      const dx = x[link.b]! - x[link.a]!;
      const dy = y[link.b]! - y[link.a]!;
      const d = Math.sqrt(dx * dx + dy * dy) || 1;
      const pull = (d - link.length) * link.strength * alpha;
      const fx = (dx / d) * pull;
      const fy = (dy / d) * pull;
      vx[link.a] = vx[link.a]! + fx;
      vy[link.a] = vy[link.a]! + fy;
      vx[link.b] = vx[link.b]! - fx;
      vy[link.b] = vy[link.b]! - fy;
    }
    for (let i = 0; i < n; i++) {
      vx[i] = (vx[i]! + (laneX[i]! - x[i]!) * lanePull[i]! * alpha) * DAMPING;
      vy[i] = (vy[i]! - y[i]! * Y_PULL * alpha) * DAMPING;
      // Cap the step so one very close pair cannot fling a node across the canvas.
      const speed = Math.sqrt(vx[i]! * vx[i]! + vy[i]! * vy[i]!);
      const cap = 60;
      const scale = speed > cap ? cap / speed : 1;
      x[i] = x[i]! + vx[i]! * scale;
      y[i] = y[i]! + vy[i]! * scale;
    }
    separate(tick < ticks - 1 ? 2 : 12);
  }

  // ----- Centre on the origin and round, so equal layouts compare equal.
  const raw = boundsOf(nodes.map((_, i) => ({ x: x[i]!, y: y[i]! })));
  const cx = (raw.minX + raw.maxX) / 2;
  const cy = (raw.minY + raw.maxY) / 2;
  const positions = new Map<NodeId, Point>();
  nodes.forEach((node, i) => {
    positions.set(node.id, { x: Math.round((x[i]! - cx) * 100) / 100, y: Math.round((y[i]! - cy) * 100) / 100 });
  });
  return { positions, bounds: boundsOf(positions.values()) };
}
