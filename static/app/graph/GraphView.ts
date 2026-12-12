/**
 * The graph canvas: one Canvas 2D element drawn imperatively, outside React.
 *
 * React hands it a `Scene` (what to show) and a `Playback` (the shockwave
 * clock); it owns the camera, pointer interaction and the frame loop. Nothing
 * here computes a metric: every ring, badge and tag is a value the engine
 * returned, passed in through the scene.
 *
 * Colour is never the only signal. Each wave also has its own ring pattern
 * (solid, dashed, dotted) and a numbered badge; kinds have their own shapes;
 * removed people are drawn hollow and struck through; healed nodes get a check.
 */

import type { EdgeType, GraphNode, NodeId, NodeKind, OrgGraph, Wave } from '../../../src/engine';
import { css, inkOn, mix, readCanvasTheme, type CanvasTheme, type Rgba } from './canvas-theme';
import { NODE_BOX, NODE_RADIUS, type Bounds, type Layout, type Point } from './layout';
import { TIMING, type Playback } from './playback';

export interface NodeMark {
  /** People: how many units they are the single point of failure for (0 = none). */
  spofCount: number;
  /** Epics, docs, goals: bus factor; null when not measured. */
  busFactor: number | null;
  /** Docs: changed after the epic started without an owner review. */
  divergent: boolean;
  /** Goals: Ship Confidence in the state being shown, and before any shock. */
  score: number | null;
  scoreBefore: number | null;
}

export interface ImpactMark {
  /** 0 = epicentre, then 1..3. */
  wave: number;
  epicentre: boolean;
  /** Short words for the canvas, e.g. "blocked +12d". */
  tag: string;
  /** The same in a few characters, for small nodes packed close together, e.g. "+12d". */
  short: string;
}

export interface HealMark {
  state: 'resolved' | 'improved' | 'unchanged';
  tag: string;
  /** For small nodes; may be empty when the check mark says it all. */
  short: string;
}

export interface Scene {
  graph: OrgGraph | null;
  layout: Layout;
  hiddenKinds: ReadonlySet<NodeKind>;
  /** Search matches; null when there is no search. */
  matches: ReadonlySet<NodeId> | null;
  selectedId: NodeId | null;
  /** Fragility overlay on or off. */
  overlay: boolean;
  marks: ReadonlyMap<NodeId, NodeMark>;
  mode: 'before' | 'shocked' | 'healed';
  impacts: ReadonlyMap<NodeId, ImpactMark> | null;
  waves: readonly Wave[] | null;
  /** People removed for good by a shock. */
  ghosts: ReadonlySet<NodeId>;
  heal: ReadonlyMap<NodeId, HealMark> | null;
  /** New ownership the approved plan creates: work item or doc -> person. */
  healEdges: ReadonlyArray<{ fromId: NodeId; toId: NodeId }>;
  /** The causal chain of the selected node, epicentre first. */
  chain: ReadonlyArray<{ fromId: NodeId; toId: NodeId }> | null;
  /** Small preview: issues and pages carry only their ring and wave badge, no text. */
  compact?: boolean;
}

export interface GraphCallbacks {
  onHover(id: NodeId | null): void;
  onSelect(id: NodeId | null): void;
  onDragMove(id: NodeId, clientX: number, clientY: number): void;
  /** Return true when the drop was consumed (the node then glides back to its place). */
  onDrop(id: NodeId, clientX: number, clientY: number): boolean;
  /** The camera moved: CSS transform for the keyboard layer, and the zoom factor. */
  onCamera(transform: string, zoom: number): void;
}

export interface Insets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

interface DrawNode {
  id: NodeId;
  kind: NodeKind;
  node: GraphNode;
  r: number;
  x: number;
  y: number;
  label: string;
  short: string;
  initials: string;
}

interface DrawEdge {
  a: DrawNode;
  b: DrawNode;
  type: EdgeType;
  /** true when the arrow points at `b`. */
  arrow: boolean;
}

interface WaveLink {
  a: DrawNode;
  b: DrawNode;
  wave: number;
  primary: boolean;
}

interface SeismicRing {
  centre: DrawNode;
  wave: number;
  reach: number;
}

const EDGE_PRIORITY: EdgeType[] = [
  'blocks',
  'supports',
  'child_of',
  'assigned_to',
  'documents',
  'member_of',
  'owned_by',
  'contributed_to',
  'owned_by_team',
];

const EDGE_STYLE: Record<EdgeType, { width: number; dash: number[]; strong: boolean; alpha: number }> = {
  blocks: { width: 1.7, dash: [], strong: true, alpha: 0.9 },
  supports: { width: 1.5, dash: [], strong: true, alpha: 0.75 },
  child_of: { width: 1.1, dash: [], strong: false, alpha: 1 },
  assigned_to: { width: 1.1, dash: [], strong: false, alpha: 1 },
  documents: { width: 1.1, dash: [5, 4], strong: false, alpha: 1 },
  member_of: { width: 1, dash: [], strong: false, alpha: 0.8 },
  owned_by: { width: 1, dash: [], strong: false, alpha: 0.6 },
  contributed_to: { width: 1, dash: [1.5, 4], strong: false, alpha: 0.85 },
  // Team ownership runs the whole width of the canvas; it is drawn only for the hovered or selected node.
  owned_by_team: { width: 1, dash: [2, 5], strong: false, alpha: 0 },
};

const MIN_ZOOM = 0.18;
const MAX_ZOOM = 3.2;
const DRAG_THRESHOLD = 4;

const easeOut = (t: number): number => 1 - Math.pow(1 - t, 3);
const easeInOut = (t: number): number => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, Math.max(1, max - 1)).trimEnd()}…`;
}

/** Break a label into at most two lines at a word boundary; the second line is cut with an ellipsis. */
function wrap(text: string, max: number): string[] {
  if (text.length <= max) return [text];
  const words = text.split(/\s+/);
  let first = '';
  let used = 0;
  while (used < words.length && (first ? first.length + 1 : 0) + words[used]!.length <= max) {
    first = first ? `${first} ${words[used]}` : words[used]!;
    used += 1;
  }
  if (!first) return [truncate(text, max)];
  const rest = words.slice(used).join(' ');
  return rest ? [first, truncate(rest, max)] : [first];
}

const LABEL_WIDTH: Record<NodeKind, number> = { team: 16, person: 18, doc: 19, issue: 20, epic: 19, goal: 22 };

function initialsOf(label: string): string {
  const words = label.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return '?';
  const first = Array.from(words[0]!)[0] ?? '';
  const last = words.length > 1 ? (Array.from(words[words.length - 1]!)[0] ?? '') : '';
  return (first + last).toUpperCase();
}

export class GraphView {
  private readonly ctx: CanvasRenderingContext2D;
  private theme: CanvasTheme;
  private scene: Scene | null = null;
  private playback: Playback | null = null;

  private nodes: DrawNode[] = [];
  private byId = new Map<NodeId, DrawNode>();
  private edges: DrawEdge[] = [];
  private teamEdges: DrawEdge[] = [];
  private adjacency = new Map<NodeId, Set<NodeId>>();
  private waveLinks: WaveLink[] = [];
  private rings: SeismicRing[] = [];
  private chainSet: Set<NodeId> | null = null;
  private overrides = new Map<NodeId, Point>();
  private returning = new Map<NodeId, { from: Point; start: number }>();

  private width = 0;
  private height = 0;
  private dpr = 1;
  private cam = { x: 0, y: 0, k: 1 };
  private camTween: { from: { x: number; y: number; k: number }; to: { x: number; y: number; k: number }; start: number; ms: number } | null = null;
  private insets: Insets = { top: 16, right: 16, bottom: 16, left: 16 };
  private userMovedCamera = false;

  private hoverId: NodeId | null = null;
  private focusId: NodeId | null = null;
  private pointer:
    | null
    | { kind: 'pan'; x: number; y: number; moved: boolean }
    | { kind: 'node'; id: NodeId; x: number; y: number; dragging: boolean; dx: number; dy: number } = null;

  private raf = 0;
  private last = 0;
  private dirty = true;
  private reduced = false;
  private destroyed = false;
  private gridPattern: { k: number; dark: boolean; pattern: CanvasPattern | null } | null = null;
  private labelCache = new Map<string, string>();
  private drawMs: number[] = [];
  private frameStamps: number[] = [];
  private resizeObserver: ResizeObserver;

  private readonly interactive: boolean;

  /**
   * `interactive: false` draws the same picture without taking the pointer or the wheel,
   * for small previews embedded in a page that must keep scrolling.
   */
  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly callbacks: GraphCallbacks,
    options?: { interactive?: boolean },
  ) {
    this.interactive = options?.interactive !== false;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) throw new Error('Canvas 2D is not available.');
    this.ctx = ctx;
    this.theme = readCanvasTheme();
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(canvas);
    if (this.interactive) {
      canvas.addEventListener('pointerdown', this.onPointerDown);
      canvas.addEventListener('pointermove', this.onPointerMove);
      canvas.addEventListener('pointerup', this.onPointerUp);
      canvas.addEventListener('pointercancel', this.onPointerCancel);
      canvas.addEventListener('pointerleave', this.onPointerLeave);
      canvas.addEventListener('wheel', this.onWheel, { passive: false });
      canvas.addEventListener('dblclick', this.onDoubleClick);
    }
    this.resize();
    this.raf = requestAnimationFrame(this.frame);
    // The bundled font may arrive after the first paint; redraw the labels when it does.
    void document.fonts?.ready.then(() => this.invalidate());
  }

  destroy(): void {
    this.destroyed = true;
    cancelAnimationFrame(this.raf);
    this.resizeObserver.disconnect();
    const c = this.canvas;
    c.removeEventListener('pointerdown', this.onPointerDown);
    c.removeEventListener('pointermove', this.onPointerMove);
    c.removeEventListener('pointerup', this.onPointerUp);
    c.removeEventListener('pointercancel', this.onPointerCancel);
    c.removeEventListener('pointerleave', this.onPointerLeave);
    c.removeEventListener('wheel', this.onWheel);
    c.removeEventListener('dblclick', this.onDoubleClick);
  }

  // -------------------------------------------------------------------------
  // Inputs
  // -------------------------------------------------------------------------

  setPlayback(playback: Playback): void {
    this.playback = playback;
  }

  setReducedMotion(reduced: boolean): void {
    this.reduced = reduced;
    this.invalidate();
  }

  refreshTheme(): void {
    this.theme = readCanvasTheme();
    this.gridPattern = null;
    this.invalidate();
  }

  setInsets(insets: Insets): void {
    this.insets = insets;
    if (!this.userMovedCamera) this.fit(false);
  }

  setFocus(id: NodeId | null): void {
    this.focusId = id;
    this.invalidate();
  }

  setScene(scene: Scene): void {
    const previous = this.scene;
    const graphChanged = previous?.graph !== scene.graph || previous?.layout !== scene.layout;
    this.scene = scene;
    if (graphChanged) {
      this.overrides.clear();
      this.returning.clear();
      this.labelCache.clear();
      this.buildNodes(scene);
      this.userMovedCamera = false;
    }
    if (graphChanged || previous?.waves !== scene.waves) this.buildWaves(scene);
    this.chainSet = null;
    if (scene.chain && scene.chain.length > 0) {
      this.chainSet = new Set<NodeId>();
      for (const step of scene.chain) {
        this.chainSet.add(step.fromId);
        this.chainSet.add(step.toId);
      }
    }
    if (graphChanged || previous?.hiddenKinds !== scene.hiddenKinds) {
      if (!this.userMovedCamera) this.fit(!graphChanged);
    }
    this.invalidate();
  }

  private buildNodes(scene: Scene): void {
    this.nodes = [];
    this.byId = new Map();
    this.edges = [];
    this.teamEdges = [];
    this.adjacency = new Map();
    const graph = scene.graph;
    if (!graph) return;
    const sorted = graph.nodes.filter((n) => n && scene.layout.positions.has(n.id)).slice().sort((p, q) => (p.id < q.id ? -1 : p.id > q.id ? 1 : 0));
    // Draw order: small work items first, people and goals on top.
    const order: Record<NodeKind, number> = { issue: 0, doc: 1, epic: 2, team: 3, person: 4, goal: 5 };
    sorted.sort((p, q) => order[p.kind] - order[q.kind]);
    for (const node of sorted) {
      const at = scene.layout.positions.get(node.id)!;
      const label = (node.label ?? '').trim() || node.key || 'Untitled';
      const draw: DrawNode = {
        id: node.id,
        kind: node.kind,
        node,
        r: NODE_RADIUS[node.kind],
        x: at.x,
        y: at.y,
        label,
        short: node.key ?? truncate(label, 12),
        initials: initialsOf(label),
      };
      this.nodes.push(draw);
      this.byId.set(node.id, draw);
      this.adjacency.set(node.id, new Set());
    }
    const best = new Map<string, DrawEdge>();
    for (const edge of graph.edges) {
      if (!edge || typeof edge.to !== 'string') continue;
      const from = this.byId.get(edge.from);
      const to = this.byId.get(edge.to);
      if (!from || !to || from === to) continue;
      this.adjacency.get(from.id)!.add(to.id);
      this.adjacency.get(to.id)!.add(from.id);
      const candidate: DrawEdge = { a: from, b: to, type: edge.type, arrow: edge.type === 'blocks' || edge.type === 'supports' };
      if (edge.type === 'owned_by_team') {
        this.teamEdges.push(candidate);
        continue;
      }
      const key = from.id < to.id ? `${from.id}|${to.id}` : `${to.id}|${from.id}`;
      const current = best.get(key);
      if (!current || EDGE_PRIORITY.indexOf(edge.type) < EDGE_PRIORITY.indexOf(current.type)) best.set(key, candidate);
    }
    this.edges = [...best.values()].sort((p, q) => EDGE_PRIORITY.indexOf(q.type) - EDGE_PRIORITY.indexOf(p.type));
  }

  private buildWaves(scene: Scene): void {
    this.waveLinks = [];
    this.rings = [];
    const waves = scene.waves;
    if (!waves || waves.length === 0) return;
    const epicentres = (waves[0]?.nodeIds ?? []).map((id) => this.byId.get(id)).filter((n): n is DrawNode => !!n);
    for (const wave of waves) {
      if (wave.wave === 0) continue;
      const seen = new Set<string>();
      for (const edge of wave.edges) {
        const a = this.byId.get(edge.fromId);
        const b = this.byId.get(edge.toId);
        if (!a || !b) continue;
        // The engine can list the same pair twice (an owner who is also the author); draw it once, primary wins.
        const key = `${a.id}|${b.id}`;
        if (seen.has(key)) {
          if (edge.primary) {
            const existing = this.waveLinks.find((l) => l.wave === wave.wave && l.a === a && l.b === b);
            if (existing) existing.primary = true;
          }
          continue;
        }
        seen.add(key);
        this.waveLinks.push({ a, b, wave: wave.wave, primary: edge.primary });
      }
      for (const centre of epicentres) {
        let reach = 0;
        for (const id of wave.nodeIds) {
          const node = this.byId.get(id);
          if (!node) continue;
          reach = Math.max(reach, Math.hypot(node.x - centre.x, node.y - centre.y));
        }
        if (reach > 0) this.rings.push({ centre, wave: wave.wave, reach: reach + 46 });
      }
    }
  }

  // -------------------------------------------------------------------------
  // Camera
  // -------------------------------------------------------------------------

  private resize(): void {
    const rect = this.canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    if (rect.width === this.width && rect.height === this.height && dpr === this.dpr) return;
    this.width = rect.width;
    this.height = rect.height;
    this.dpr = dpr;
    this.canvas.width = Math.max(1, Math.round(rect.width * dpr));
    this.canvas.height = Math.max(1, Math.round(rect.height * dpr));
    this.gridPattern = null;
    if (!this.userMovedCamera) this.fit(false);
    this.publishCamera();
    this.invalidate();
  }

  private visible(node: DrawNode): boolean {
    return !this.scene?.hiddenKinds.has(node.kind);
  }

  private contentBounds(): Bounds {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const node of this.nodes) {
      if (!this.visible(node)) continue;
      // The node, its label underneath and its badges.
      const box = NODE_BOX[node.kind];
      minX = Math.min(minX, node.x - box.halfWidth);
      maxX = Math.max(maxX, node.x + box.halfWidth);
      minY = Math.min(minY, node.y - box.up);
      maxY = Math.max(maxY, node.y + box.down);
    }
    if (!Number.isFinite(minX)) return { minX: -300, minY: -200, maxX: 300, maxY: 200 };
    return { minX: minX - 12, minY: minY - 12, maxX: maxX + 12, maxY: maxY + 12 };
  }

  private fitTarget(): { x: number; y: number; k: number } {
    const b = this.contentBounds();
    const w = Math.max(40, this.width - this.insets.left - this.insets.right);
    const h = Math.max(40, this.height - this.insets.top - this.insets.bottom);
    const k = clamp(Math.min(w / (b.maxX - b.minX), h / (b.maxY - b.minY)), MIN_ZOOM, 1.9);
    return {
      k,
      x: (b.minX + b.maxX) / 2 - (this.insets.left - this.insets.right) / 2 / k,
      y: (b.minY + b.maxY) / 2 - (this.insets.top - this.insets.bottom) / 2 / k,
    };
  }

  fit(animated = true): void {
    if (this.width === 0 || this.height === 0) return;
    this.userMovedCamera = false;
    this.moveCamera(this.fitTarget(), animated);
  }

  zoomBy(factor: number): void {
    this.userMovedCamera = true;
    this.moveCamera({ ...this.cam, k: clamp(this.cam.k * factor, MIN_ZOOM, MAX_ZOOM) }, true, 180);
  }

  /** Bring a node into view, zooming in a little when the graph is small on screen. */
  centerOn(id: NodeId, zoomIn = false): void {
    const node = this.byId.get(id);
    if (!node) return;
    this.userMovedCamera = true;
    this.moveCamera({ x: node.x, y: node.y, k: zoomIn ? Math.max(this.cam.k, 1.15) : this.cam.k }, true);
  }

  /** Pan just enough that a node is inside the viewport (keyboard navigation). */
  ensureVisible(id: NodeId): void {
    const node = this.byId.get(id);
    if (!node) return;
    const p = this.toScreen(node.x, node.y);
    const margin = 70;
    let dx = 0;
    let dy = 0;
    if (p.x < this.insets.left + margin) dx = p.x - (this.insets.left + margin);
    if (p.x > this.width - this.insets.right - margin) dx = p.x - (this.width - this.insets.right - margin);
    if (p.y < this.insets.top + margin) dy = p.y - (this.insets.top + margin);
    if (p.y > this.height - this.insets.bottom - margin) dy = p.y - (this.height - this.insets.bottom - margin);
    if (dx === 0 && dy === 0) return;
    this.userMovedCamera = true;
    this.moveCamera({ x: this.cam.x + dx / this.cam.k, y: this.cam.y + dy / this.cam.k, k: this.cam.k }, true, 200);
  }

  /** Put every dragged node back where the layout placed it, and fit. */
  resetLayout(): void {
    const now = performance.now();
    for (const [id, at] of this.overrides) this.returning.set(id, { from: { ...at }, start: now });
    this.overrides.clear();
    if (this.reduced) this.finishReturns();
    this.fit(true);
  }

  private moveCamera(to: { x: number; y: number; k: number }, animated: boolean, ms = 420): void {
    if (!animated || this.reduced) {
      this.cam = { ...to };
      this.camTween = null;
      this.publishCamera();
      this.invalidate();
      return;
    }
    this.camTween = { from: { ...this.cam }, to, start: performance.now(), ms };
    this.invalidate();
  }

  private publishCamera(): void {
    const { x, y, k } = this.cam;
    this.callbacks.onCamera(`translate(${this.width / 2 - x * k}px, ${this.height / 2 - y * k}px) scale(${k})`, k);
  }

  private toScreen(x: number, y: number): Point {
    return { x: (x - this.cam.x) * this.cam.k + this.width / 2, y: (y - this.cam.y) * this.cam.k + this.height / 2 };
  }

  private toWorld(sx: number, sy: number): Point {
    return { x: (sx - this.width / 2) / this.cam.k + this.cam.x, y: (sy - this.height / 2) / this.cam.k + this.cam.y };
  }

  /** Where a node is on screen, in CSS pixels relative to the canvas. */
  screenPoint(id: NodeId): { x: number; y: number; r: number } | null {
    const node = this.byId.get(id);
    if (!node) return null;
    const p = this.toScreen(node.x, node.y);
    return { x: p.x, y: p.y, r: node.r * this.cam.k };
  }

  /** The nearest visible node in a direction, for arrow-key navigation. */
  neighbourInDirection(id: NodeId, direction: 'left' | 'right' | 'up' | 'down'): NodeId | null {
    const from = this.byId.get(id);
    if (!from) return null;
    let best: DrawNode | null = null;
    let bestCost = Infinity;
    for (const node of this.nodes) {
      if (node === from || !this.visible(node)) continue;
      const dx = node.x - from.x;
      const dy = node.y - from.y;
      const along = direction === 'left' ? -dx : direction === 'right' ? dx : direction === 'up' ? -dy : dy;
      const across = direction === 'left' || direction === 'right' ? Math.abs(dy) : Math.abs(dx);
      if (along <= 4) continue;
      const cost = along + across * 2.2;
      if (cost < bestCost) {
        bestCost = cost;
        best = node;
      }
    }
    return best?.id ?? null;
  }

  /** Frame statistics for the last frames that were actually drawn. */
  perf(): { frames: number; meanDrawMs: number; maxDrawMs: number; fps: number } {
    const draws = this.drawMs;
    const stamps = this.frameStamps;
    const span = stamps.length > 1 ? stamps[stamps.length - 1]! - stamps[0]! : 0;
    return {
      frames: draws.length,
      meanDrawMs: draws.length ? draws.reduce((s, v) => s + v, 0) / draws.length : 0,
      maxDrawMs: draws.length ? Math.max(...draws) : 0,
      fps: span > 0 ? ((stamps.length - 1) * 1000) / span : 0,
    };
  }

  resetPerf(): void {
    this.drawMs = [];
    this.frameStamps = [];
  }

  // -------------------------------------------------------------------------
  // Pointer
  // -------------------------------------------------------------------------

  private local(event: PointerEvent | WheelEvent | MouseEvent): Point {
    const rect = this.canvas.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  private nodeAt(sx: number, sy: number): DrawNode | null {
    const w = this.toWorld(sx, sy);
    const slack = 5 / this.cam.k;
    for (let i = this.nodes.length - 1; i >= 0; i--) {
      const node = this.nodes[i]!;
      if (!this.visible(node)) continue;
      const dx = w.x - node.x;
      const dy = w.y - node.y;
      if (node.kind === 'team') {
        if (Math.abs(dx) <= node.r * 1.25 + slack && Math.abs(dy) <= node.r * 0.66 + slack) return node;
      } else if (dx * dx + dy * dy <= (node.r + slack) * (node.r + slack)) {
        return node;
      }
    }
    return null;
  }

  private setHover(id: NodeId | null): void {
    if (this.hoverId === id) return;
    this.hoverId = id;
    this.callbacks.onHover(id);
    this.invalidate();
  }

  private onPointerDown = (event: PointerEvent): void => {
    if (event.button !== 0) return;
    const p = this.local(event);
    const hit = this.nodeAt(p.x, p.y);
    this.canvas.setPointerCapture(event.pointerId);
    if (hit) {
      const w = this.toWorld(p.x, p.y);
      this.pointer = { kind: 'node', id: hit.id, x: p.x, y: p.y, dragging: false, dx: hit.x - w.x, dy: hit.y - w.y };
    } else {
      this.pointer = { kind: 'pan', x: p.x, y: p.y, moved: false };
      this.canvas.style.cursor = 'grabbing';
    }
  };

  private onPointerMove = (event: PointerEvent): void => {
    const p = this.local(event);
    const state = this.pointer;
    if (!state) {
      const hit = this.nodeAt(p.x, p.y);
      this.setHover(hit?.id ?? null);
      this.canvas.style.cursor = hit ? 'pointer' : 'grab';
      return;
    }
    if (state.kind === 'pan') {
      const dx = p.x - state.x;
      const dy = p.y - state.y;
      if (!state.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
      state.moved = true;
      state.x = p.x;
      state.y = p.y;
      this.camTween = null;
      this.userMovedCamera = true;
      this.cam.x -= dx / this.cam.k;
      this.cam.y -= dy / this.cam.k;
      this.setHover(null);
      this.publishCamera();
      this.invalidate();
      return;
    }
    if (!state.dragging && Math.hypot(p.x - state.x, p.y - state.y) < DRAG_THRESHOLD) return;
    state.dragging = true;
    const node = this.byId.get(state.id);
    if (!node) return;
    const w = this.toWorld(p.x, p.y);
    node.x = w.x + state.dx;
    node.y = w.y + state.dy;
    this.overrides.set(node.id, { x: node.x, y: node.y });
    this.returning.delete(node.id);
    this.canvas.style.cursor = 'grabbing';
    this.setHover(null);
    this.callbacks.onDragMove(node.id, event.clientX, event.clientY);
    this.invalidate();
  };

  private onPointerUp = (event: PointerEvent): void => {
    const state = this.pointer;
    this.pointer = null;
    if (this.canvas.hasPointerCapture(event.pointerId)) this.canvas.releasePointerCapture(event.pointerId);
    this.canvas.style.cursor = 'grab';
    if (!state) return;
    if (state.kind === 'pan') {
      if (!state.moved) this.callbacks.onSelect(null);
      return;
    }
    if (!state.dragging) {
      this.callbacks.onSelect(state.id);
      return;
    }
    const consumed = this.callbacks.onDrop(state.id, event.clientX, event.clientY);
    if (consumed) {
      const at = this.overrides.get(state.id);
      this.overrides.delete(state.id);
      if (at) this.returning.set(state.id, { from: { ...at }, start: performance.now() });
      if (this.reduced) this.finishReturns();
      this.invalidate();
    }
  };

  private onPointerCancel = (): void => {
    this.pointer = null;
    this.canvas.style.cursor = 'grab';
  };

  private onPointerLeave = (): void => {
    if (!this.pointer) this.setHover(null);
  };

  private onWheel = (event: WheelEvent): void => {
    event.preventDefault();
    const p = this.local(event);
    const before = this.toWorld(p.x, p.y);
    const delta = event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY;
    const k = clamp(this.cam.k * Math.exp(-delta * 0.0016), MIN_ZOOM, MAX_ZOOM);
    this.camTween = null;
    this.userMovedCamera = true;
    this.cam.k = k;
    // Keep the point under the cursor where it is.
    this.cam.x = before.x - (p.x - this.width / 2) / k;
    this.cam.y = before.y - (p.y - this.height / 2) / k;
    this.setHover(null);
    this.publishCamera();
    this.invalidate();
  };

  private onDoubleClick = (event: MouseEvent): void => {
    const p = this.local(event);
    if (!this.nodeAt(p.x, p.y)) this.fit(true);
  };

  // -------------------------------------------------------------------------
  // Frame loop
  // -------------------------------------------------------------------------

  invalidate(): void {
    this.dirty = true;
  }

  private finishReturns(): void {
    for (const id of this.returning.keys()) {
      const node = this.byId.get(id);
      const home = this.scene?.layout.positions.get(id);
      if (node && home) {
        node.x = home.x;
        node.y = home.y;
      }
    }
    this.returning.clear();
  }

  private frame = (now: number): void => {
    if (this.destroyed) return;
    this.raf = requestAnimationFrame(this.frame);
    const elapsed = this.last ? now - this.last : 16;
    this.last = now;

    let moving = false;
    const playback = this.playback;
    if (playback && playback.animating) {
      playback.advance(elapsed);
      moving = true;
    }
    if (this.camTween) {
      const t = clamp((now - this.camTween.start) / this.camTween.ms, 0, 1);
      const e = easeOut(t);
      const { from, to } = this.camTween;
      this.cam = { x: from.x + (to.x - from.x) * e, y: from.y + (to.y - from.y) * e, k: from.k + (to.k - from.k) * e };
      if (t >= 1) this.camTween = null;
      this.publishCamera();
      moving = true;
    }
    if (this.returning.size > 0) {
      for (const [id, item] of this.returning) {
        const node = this.byId.get(id);
        const home = this.scene?.layout.positions.get(id);
        if (!node || !home) {
          this.returning.delete(id);
          continue;
        }
        const t = clamp((now - item.start) / 360, 0, 1);
        const e = easeOut(t);
        node.x = item.from.x + (home.x - item.from.x) * e;
        node.y = item.from.y + (home.y - item.from.y) * e;
        if (t >= 1) this.returning.delete(id);
      }
      moving = true;
    }
    if (this.ambient()) moving = true;
    if (!moving && !this.dirty) return;
    this.dirty = false;
    const started = performance.now();
    this.draw(now);
    const cost = performance.now() - started;
    this.drawMs.push(cost);
    this.frameStamps.push(now);
    if (this.drawMs.length > 600) {
      this.drawMs.shift();
      this.frameStamps.shift();
    }
  };

  /** Slow idle motion (halo breathing, the marching dashes of a rescue plan). Off with reduced motion and on big graphs. */
  private ambient(): boolean {
    const scene = this.scene;
    if (!scene || this.reduced || this.nodes.length > 300 || document.hidden) return false;
    if (scene.mode === 'healed' && scene.healEdges.length > 0) return true;
    if (scene.mode !== 'before' || !scene.overlay) return false;
    for (const mark of scene.marks.values()) if (mark.spofCount > 0) return true;
    return false;
  }

  // -------------------------------------------------------------------------
  // Drawing
  // -------------------------------------------------------------------------

  private grid(): CanvasPattern | null {
    const k = this.cam.k;
    const step = 40 * k * this.dpr;
    if (step < 9) return null;
    const cached = this.gridPattern;
    if (cached && Math.abs(cached.k - k) < 1e-6 && cached.dark === this.theme.dark) return cached.pattern;
    const tile = document.createElement('canvas');
    const size = Math.max(2, Math.round(step));
    tile.width = size;
    tile.height = size;
    const t = tile.getContext('2d');
    if (!t) return null;
    t.fillStyle = css(this.theme.grid);
    const dot = Math.max(1, Math.round(1.1 * this.dpr * Math.min(1.4, Math.max(0.8, k))));
    t.fillRect(0, 0, dot, dot);
    const pattern = this.ctx.createPattern(tile, 'repeat');
    this.gridPattern = { k, dark: this.theme.dark, pattern };
    return pattern;
  }

  private draw(now: number): void {
    const ctx = this.ctx;
    const theme = this.theme;
    const scene = this.scene;
    const { dpr, width, height } = this;
    const k = this.cam.k;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.fillStyle = css(theme.canvas);
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);

    const pattern = this.grid();
    if (pattern) {
      const step = Math.max(2, Math.round(40 * k * dpr));
      const ox = ((((width / 2 - this.cam.x * k) * dpr) % step) + step) % step;
      const oy = ((((height / 2 - this.cam.y * k) * dpr) % step) + step) % step;
      ctx.save();
      ctx.translate(ox, oy);
      ctx.fillStyle = pattern;
      ctx.fillRect(-step, -step, this.canvas.width + 2 * step, this.canvas.height + 2 * step);
      ctx.restore();
    }
    if (!scene || this.nodes.length === 0) return;

    const playback = this.playback;
    const shocked = scene.mode !== 'before' && !!scene.impacts;
    // In the healed view every wave has landed; in the shocked view the clock decides.
    const time = scene.mode === 'healed' || !playback ? Number.POSITIVE_INFINITY : playback.time;
    const playing = scene.mode === 'shocked' && !!playback?.animating;

    // The ground shakes for a moment when the epicentre breaks.
    let shakeX = 0;
    let shakeY = 0;
    if (playing && !this.reduced && time < 420) {
      const decay = 1 - time / 420;
      shakeX = Math.sin(time / 17) * 5 * decay;
      shakeY = Math.cos(time / 13) * 4 * decay;
    }
    ctx.setTransform(dpr * k, 0, 0, dpr * k, (width / 2 - this.cam.x * k + shakeX) * dpr, (height / 2 - this.cam.y * k + shakeY) * dpr);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const hover = this.hoverId && this.byId.has(this.hoverId) ? this.hoverId : null;
    const near = hover ? this.adjacency.get(hover) : null;
    const matches = scene.matches;
    const chain = !hover && !matches && shocked ? this.chainSet : null;
    const lit = (node: DrawNode): number => {
      if (matches) return matches.has(node.id) ? 1 : 0.16;
      if (hover) return node.id === hover || near!.has(node.id) ? 1 : 0.2;
      if (chain) return chain.has(node.id) ? 1 : 0.42;
      return 1;
    };

    this.drawEdges(scene, hover, lit, shocked ? 0.55 : 1);
    if (shocked && playback) {
      this.drawSeismicRings(time, playback);
      this.drawWaveLinks(scene, time, playback, lit, playing);
    }
    if (chain && scene.chain) this.drawChain(scene.chain);
    if (scene.mode === 'healed') this.drawHealEdges(scene, now);

    const fontPx = clamp(11.5 * Math.pow(k, 0.55), 9.5, 15) / k;
    for (const node of this.nodes) {
      if (!this.visible(node)) continue;
      this.drawNode(scene, node, lit(node), time, playback, now, shocked, fontPx, hover);
    }
  }

  private drawEdges(scene: Scene, hover: NodeId | null, lit: (n: DrawNode) => number, quiet: number): void {
    const ctx = this.ctx;
    const theme = this.theme;
    const k = this.cam.k;
    const px = 1 / k;
    const big = this.nodes.length > 400;
    let run: EdgeType | null = null;
    let runAlpha = -1;
    const flush = (): void => {
      if (run !== null) ctx.stroke();
      run = null;
    };
    const arrows: Array<{ edge: DrawEdge; alpha: number; strong: boolean }> = [];
    const pass = (list: DrawEdge[], teamOnly: boolean): void => {
      for (const edge of list) {
        if (!this.visible(edge.a) || !this.visible(edge.b)) continue;
        const style = EDGE_STYLE[edge.type];
        const incident = hover !== null && (edge.a.id === hover || edge.b.id === hover);
        const selected = scene.selectedId !== null && (edge.a.id === scene.selectedId || edge.b.id === scene.selectedId);
        if (teamOnly && !incident && !selected) continue;
        if (big && !incident && (edge.type === 'contributed_to' || edge.type === 'owned_by')) continue;
        const base = teamOnly ? 0.7 : style.alpha;
        const alpha = incident ? 1 : Math.min(lit(edge.a), lit(edge.b)) * base * quiet;
        const quantised = Math.round(alpha * 20) / 20;
        if (run !== edge.type || runAlpha !== quantised || incident) {
          flush();
          ctx.beginPath();
          ctx.setLineDash(style.dash.map((d) => d * Math.max(1, px)));
          ctx.lineWidth = (style.width + (incident ? 0.9 : 0)) * Math.max(px, 0.75);
          ctx.strokeStyle = css(incident || style.strong ? theme.edgeStrong : theme.edge, quantised);
          run = edge.type;
          runAlpha = quantised;
        }
        ctx.moveTo(edge.a.x, edge.a.y);
        ctx.lineTo(edge.b.x, edge.b.y);
        if (incident) flush();
        if (edge.arrow) arrows.push({ edge, alpha: quantised, strong: incident });
      }
      flush();
    };
    pass(this.edges, false);
    pass(this.teamEdges, true);
    ctx.setLineDash([]);
    for (const { edge, alpha } of arrows) {
      this.arrowHead(edge.a, edge.b, css(theme.edgeStrong, alpha), 7);
    }
  }

  /** A small arrowhead where the line from `a` meets the edge of `b`. */
  private arrowHead(a: Point, b: DrawNode | (Point & { r: number }), fill: string, size: number): void {
    const ctx = this.ctx;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const d = Math.hypot(dx, dy);
    if (d < b.r + size + 2) return;
    const ux = dx / d;
    const uy = dy / d;
    const tipX = b.x - ux * (b.r + 4);
    const tipY = b.y - uy * (b.r + 4);
    ctx.beginPath();
    ctx.moveTo(tipX, tipY);
    ctx.lineTo(tipX - ux * size - uy * size * 0.5, tipY - uy * size + ux * size * 0.5);
    ctx.lineTo(tipX - ux * size + uy * size * 0.5, tipY - uy * size - ux * size * 0.5);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
  }

  private drawSeismicRings(time: number, playback: Playback): void {
    const ctx = this.ctx;
    const theme = this.theme;
    if (!Number.isFinite(time) || this.reduced) return;
    const ring = (x: number, y: number, radius: number, colour: Rgba, strength: number): void => {
      if (radius <= 0 || strength <= 0.01) return;
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.lineWidth = 18;
      ctx.strokeStyle = css(colour, 0.07 * strength);
      ctx.stroke();
      ctx.lineWidth = 6;
      ctx.strokeStyle = css(colour, 0.16 * strength);
      ctx.stroke();
      ctx.lineWidth = 2;
      ctx.strokeStyle = css(colour, 0.7 * strength);
      ctx.stroke();
    };
    // The break itself: two quick rings from every epicentre.
    const centres = new Set(this.rings.map((r) => r.centre));
    const epicentres = centres.size > 0 ? [...centres] : (this.scene?.waves?.[0]?.nodeIds ?? []).map((id) => this.byId.get(id)).filter((n): n is DrawNode => !!n);
    for (const centre of epicentres) {
      for (const delay of [0, 220]) {
        const p = (time - delay) / (TIMING.epicentre + 200);
        if (p > 0 && p < 1) ring(centre.x, centre.y, centre.r + easeOut(p) * 150, theme.wave[1], 1 - p);
      }
    }
    for (const item of this.rings) {
      const p = (time - playback.waveStart(item.wave)) / TIMING.ring;
      if (p <= 0 || p >= 1) continue;
      ring(item.centre.x, item.centre.y, item.centre.r + easeOut(p) * item.reach, theme.wave[Math.min(3, item.wave)]!, Math.pow(1 - p, 0.8));
    }
  }

  private drawWaveLinks(scene: Scene, time: number, playback: Playback, lit: (n: DrawNode) => number, playing: boolean): void {
    const ctx = this.ctx;
    const theme = this.theme;
    const px = Math.max(1 / this.cam.k, 0.75);
    const healed = scene.mode === 'healed';
    for (const link of this.waveLinks) {
      if (!this.visible(link.a) || !this.visible(link.b)) continue;
      const start = playback.waveStart(link.wave);
      const raw = Number.isFinite(time) ? (time - start) / TIMING.travel : 1;
      if (raw <= 0) continue;
      const p = raw >= 1 ? 1 : easeInOut(raw);
      const colour = theme.wave[Math.min(3, link.wave)]!;
      const alpha = Math.min(lit(link.a), lit(link.b)) * (healed ? 0.28 : link.primary ? 0.95 : 0.6);
      const hx = link.a.x + (link.b.x - link.a.x) * p;
      const hy = link.a.y + (link.b.y - link.a.y) * p;
      ctx.beginPath();
      ctx.setLineDash(link.primary ? [] : [6 * px, 5 * px]);
      ctx.lineWidth = (link.primary ? 2.6 : 1.6) * px;
      ctx.strokeStyle = css(colour, alpha);
      ctx.moveTo(link.a.x, link.a.y);
      ctx.lineTo(hx, hy);
      ctx.stroke();
      ctx.setLineDash([]);
      if (p >= 1) {
        if (link.primary && !healed) this.arrowHead(link.a, link.b, css(colour, alpha), 8);
      } else if (playing) {
        // The travelling pulse.
        ctx.beginPath();
        ctx.arc(hx, hy, 11, 0, Math.PI * 2);
        ctx.fillStyle = css(colour, 0.18);
        ctx.fill();
        ctx.beginPath();
        ctx.arc(hx, hy, 4.5, 0, Math.PI * 2);
        ctx.fillStyle = css(colour, 1);
        ctx.fill();
      }
    }
  }

  private drawChain(chain: ReadonlyArray<{ fromId: NodeId; toId: NodeId }>): void {
    const ctx = this.ctx;
    const px = Math.max(1 / this.cam.k, 0.75);
    ctx.setLineDash([]);
    let step = 0;
    for (const link of chain) {
      const a = this.byId.get(link.fromId);
      const b = this.byId.get(link.toId);
      if (!a || !b || a === b || !this.visible(a) || !this.visible(b)) continue;
      step += 1;
      ctx.beginPath();
      ctx.lineWidth = 6 * px;
      ctx.strokeStyle = css(this.theme.focus, 0.28);
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
      // Step number at the middle of the hop.
      const mx = (a.x + b.x) / 2;
      const my = (a.y + b.y) / 2;
      ctx.beginPath();
      ctx.arc(mx, my, 9, 0, Math.PI * 2);
      ctx.fillStyle = css(this.theme.focus);
      ctx.fill();
      ctx.fillStyle = inkOn(this.theme.focus);
      ctx.font = `700 10px ${this.theme.font}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(step), mx, my + 0.5);
    }
  }

  private drawHealEdges(scene: Scene, now: number): void {
    const ctx = this.ctx;
    const colour = this.theme.heal;
    const px = Math.max(1 / this.cam.k, 0.75);
    for (const link of scene.healEdges) {
      const a = this.byId.get(link.fromId);
      const b = this.byId.get(link.toId);
      if (!a || !b || !this.visible(a) || !this.visible(b)) continue;
      // A gentle arc, so a new owner line is told apart from the straight edges under it.
      const mx = (a.x + b.x) / 2;
      const my = (a.y + b.y) / 2;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const d = Math.hypot(dx, dy) || 1;
      const bend = Math.min(60, d * 0.18);
      const cx = mx - (dy / d) * bend;
      const cy = my + (dx / d) * bend;
      ctx.beginPath();
      ctx.setLineDash([9 * px, 6 * px]);
      ctx.lineDashOffset = this.reduced ? 0 : -(now / 45) * px;
      ctx.lineWidth = 2.4 * px;
      ctx.strokeStyle = css(colour, 0.95);
      ctx.moveTo(a.x, a.y);
      ctx.quadraticCurveTo(cx, cy, b.x, b.y);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.lineDashOffset = 0;
      this.arrowHead({ x: cx, y: cy }, b, css(colour), 9);
    }
  }

  private shape(node: DrawNode, grow = 0): void {
    const ctx = this.ctx;
    const { x, y } = node;
    const r = node.r + grow;
    ctx.beginPath();
    switch (node.kind) {
      case 'person':
        ctx.arc(x, y, r, 0, Math.PI * 2);
        break;
      case 'team': {
        const w = r * 1.25;
        const h = r * 0.66;
        ctx.roundRect(x - w, y - h, w * 2, h * 2, h);
        break;
      }
      case 'epic':
        ctx.moveTo(x, y - r);
        ctx.lineTo(x + r, y);
        ctx.lineTo(x, y + r);
        ctx.lineTo(x - r, y);
        ctx.closePath();
        break;
      case 'issue': {
        const s = r * 0.86;
        ctx.roundRect(x - s, y - s, s * 2, s * 2, 5 + grow * 0.5);
        break;
      }
      case 'doc': {
        const w = r * 0.78;
        const h = r;
        const fold = r * 0.5;
        ctx.moveTo(x - w, y - h);
        ctx.lineTo(x + w - fold, y - h);
        ctx.lineTo(x + w, y - h + fold);
        ctx.lineTo(x + w, y + h);
        ctx.lineTo(x - w, y + h);
        ctx.closePath();
        break;
      }
      case 'goal':
        for (let i = 0; i < 6; i++) {
          const angle = (Math.PI / 3) * i - Math.PI / 2;
          const px = x + Math.cos(angle) * r;
          const py = y + Math.sin(angle) * r;
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
        break;
    }
  }

  private glyph(node: DrawNode, colour: string, ink: string, mark: NodeMark | undefined, score: number | null): void {
    const ctx = this.ctx;
    const theme = this.theme;
    const { x, y, r } = node;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    switch (node.kind) {
      case 'person':
        ctx.fillStyle = ink;
        ctx.font = `700 ${r * 0.72}px ${theme.font}`;
        ctx.fillText(node.initials, x, y + 0.5);
        break;
      case 'team': {
        ctx.fillStyle = colour;
        for (const [ox, rr] of [
          [-r * 0.5, r * 0.17],
          [0, r * 0.23],
          [r * 0.5, r * 0.17],
        ] as const) {
          ctx.beginPath();
          ctx.arc(x + ox, y, rr, 0, Math.PI * 2);
          ctx.fill();
        }
        break;
      }
      case 'epic':
        ctx.strokeStyle = colour;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(x - r * 0.3, y - r * 0.14);
        ctx.lineTo(x + r * 0.3, y - r * 0.14);
        ctx.moveTo(x - r * 0.3, y + r * 0.14);
        ctx.lineTo(x + r * 0.3, y + r * 0.14);
        ctx.stroke();
        break;
      case 'issue': {
        const status = (node.node as { status?: string | null }).status ?? 'todo';
        ctx.strokeStyle = colour;
        ctx.fillStyle = colour;
        ctx.lineWidth = 1.8;
        if (status === 'done') {
          ctx.beginPath();
          ctx.moveTo(x - r * 0.34, y + r * 0.02);
          ctx.lineTo(x - r * 0.08, y + r * 0.28);
          ctx.lineTo(x + r * 0.38, y - r * 0.26);
          ctx.stroke();
        } else if (status === 'in_progress') {
          ctx.beginPath();
          ctx.arc(x, y, r * 0.32, 0, Math.PI * 2);
          ctx.stroke();
          ctx.beginPath();
          ctx.arc(x, y, r * 0.32, -Math.PI / 2, Math.PI / 2);
          ctx.fill();
        } else if (status === 'blocked') {
          ctx.beginPath();
          ctx.moveTo(x - r * 0.34, y);
          ctx.lineTo(x + r * 0.34, y);
          ctx.stroke();
        } else {
          ctx.beginPath();
          ctx.arc(x, y, r * 0.32, 0, Math.PI * 2);
          ctx.stroke();
        }
        break;
      }
      case 'doc':
        ctx.strokeStyle = colour;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(x - r * 0.4, y - r * 0.05);
        ctx.lineTo(x + r * 0.4, y - r * 0.05);
        ctx.moveTo(x - r * 0.4, y + r * 0.3);
        ctx.lineTo(x + r * 0.4, y + r * 0.3);
        ctx.moveTo(x - r * 0.4, y + r * 0.65);
        ctx.lineTo(x + r * 0.12, y + r * 0.65);
        ctx.stroke();
        break;
      case 'goal': {
        const value = score ?? mark?.score ?? null;
        const gauge = r * 0.66;
        ctx.lineWidth = 3.2;
        ctx.beginPath();
        ctx.arc(x, y, gauge, 0, Math.PI * 2);
        ctx.strokeStyle = css(theme.textSubtlest, 0.25);
        ctx.stroke();
        if (value !== null) {
          const tone = value >= 75 ? theme.success : value >= 50 ? theme.warningBold : theme.danger;
          ctx.beginPath();
          ctx.arc(x, y, gauge, -Math.PI / 2, -Math.PI / 2 + (Math.PI * 2 * clamp(value, 0, 100)) / 100);
          ctx.strokeStyle = css(tone);
          ctx.stroke();
          ctx.fillStyle = css(theme.text);
          ctx.font = `750 ${r * 0.52}px ${theme.font}`;
          ctx.fillText(String(value), x, y + 0.5);
        }
        break;
      }
    }
  }

  private badge(x: number, y: number, text: string, fill: Rgba, radius = 8.5): void {
    const ctx = this.ctx;
    ctx.beginPath();
    ctx.arc(x, y, radius + 1.6, 0, Math.PI * 2);
    ctx.fillStyle = css(this.theme.canvas);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fillStyle = css(fill);
    ctx.fill();
    ctx.fillStyle = inkOn(fill);
    ctx.font = `750 ${radius * 1.2}px ${this.theme.font}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x, y + 0.5);
  }

  private pill(x: number, y: number, text: string, fill: Rgba, ink: Rgba, border: Rgba): void {
    const ctx = this.ctx;
    ctx.font = `700 8.5px ${this.theme.font}`;
    const w = ctx.measureText(text).width + 9;
    const h = 13;
    ctx.beginPath();
    ctx.roundRect(x - w / 2, y - h / 2, w, h, 4);
    ctx.fillStyle = css(fill);
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = css(border, 0.7);
    ctx.stroke();
    ctx.fillStyle = css(ink);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x, y + 0.5);
  }

  private check(x: number, y: number, radius: number, fill: Rgba): void {
    const ctx = this.ctx;
    ctx.beginPath();
    ctx.arc(x, y, radius + 1.6, 0, Math.PI * 2);
    ctx.fillStyle = css(this.theme.canvas);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fillStyle = css(fill);
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(x - radius * 0.45, y + radius * 0.02);
    ctx.lineTo(x - radius * 0.1, y + radius * 0.38);
    ctx.lineTo(x + radius * 0.48, y - radius * 0.32);
    ctx.lineWidth = 1.8;
    ctx.strokeStyle = inkOn(fill);
    ctx.stroke();
  }

  private waveRing(node: DrawNode, wave: number, colour: Rgba, alpha: number, grow: number, width: number): void {
    const ctx = this.ctx;
    this.shape(node, 6 + grow);
    // Pattern per wave, so the order of the cascade does not depend on telling red from amber from yellow.
    ctx.setLineDash(wave <= 1 ? [] : wave === 2 ? [8, 5] : [1.5, 5.5]);
    ctx.lineWidth = width;
    ctx.strokeStyle = css(colour, alpha);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  private text(lines: Array<{ text: string; colour: string; weight: number; size: number }>, x: number, top: number, alpha: number): void {
    const ctx = this.ctx;
    const halo = this.nodes.length <= 300;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    let y = top;
    for (const line of lines) {
      ctx.font = `${line.weight} ${line.size}px ${this.theme.font}`;
      if (halo) {
        ctx.lineWidth = line.size * 0.34;
        ctx.strokeStyle = css(this.theme.labelHalo, alpha);
        ctx.strokeText(line.text, x, y);
      }
      ctx.fillStyle = line.colour;
      ctx.fillText(line.text, x, y);
      y += line.size * 1.28;
    }
  }

  private cached(key: string, make: () => string): string {
    let value = this.labelCache.get(key);
    if (value === undefined) {
      value = make();
      this.labelCache.set(key, value);
    }
    return value;
  }

  private drawNode(
    scene: Scene,
    node: DrawNode,
    alpha: number,
    time: number,
    playback: Playback | null,
    now: number,
    shocked: boolean,
    fontPx: number,
    hover: NodeId | null,
  ): void {
    const ctx = this.ctx;
    const theme = this.theme;
    const k = this.cam.k;
    const mark = scene.marks.get(node.id);
    const impact = shocked ? scene.impacts!.get(node.id) : undefined;
    const hitAt = impact && playback ? playback.hitTime(impact.wave) : 0;
    const revealed = !!impact && time >= hitAt;
    const heal = scene.mode === 'healed' ? scene.heal?.get(node.id) : undefined;
    const ghost = shocked && scene.ghosts.has(node.id);
    const kind = theme.kind[node.kind];
    const emphasised = node.id === hover || node.id === scene.selectedId || node.id === this.focusId;

    ctx.globalAlpha = alpha;

    // ----- Fragility halo: a person who is the single point of failure for something.
    if (scene.overlay && mark && mark.spofCount > 0 && !ghost) {
      const breathe = this.reduced || scene.mode !== 'before' ? 0.5 : 0.5 + 0.5 * Math.sin(now / 520 + node.x * 0.01);
      const quiet = scene.mode === 'before' ? 1 : 0.45;
      ctx.beginPath();
      ctx.arc(node.x, node.y, node.r + 13 + breathe * 3, 0, Math.PI * 2);
      ctx.fillStyle = css(theme.danger, (0.07 + breathe * 0.05) * quiet);
      ctx.fill();
      ctx.beginPath();
      ctx.arc(node.x, node.y, node.r + 6.5, 0, Math.PI * 2);
      ctx.lineWidth = 2;
      ctx.strokeStyle = css(theme.danger, 0.95 * quiet);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(node.x, node.y, node.r + 11.5 + breathe * 2, 0, Math.PI * 2);
      ctx.lineWidth = 1.2;
      ctx.strokeStyle = css(theme.danger, (0.3 + breathe * 0.3) * quiet);
      ctx.stroke();
    }

    // ----- Body.
    const tint = node.kind === 'person' ? kind : mix(theme.nodeFill, kind, theme.dark ? 0.2 : 0.11);
    this.shape(node);
    if (ghost) {
      ctx.fillStyle = css(theme.canvas);
      ctx.fill();
      ctx.setLineDash([4, 4]);
      ctx.lineWidth = 2;
      ctx.strokeStyle = css(theme.wave[1]);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = css(theme.textSubtlest);
      ctx.font = `700 ${node.r * 0.72}px ${theme.font}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(node.initials, node.x, node.y + 0.5);
      ctx.beginPath();
      ctx.moveTo(node.x - node.r * 0.72, node.y + node.r * 0.72);
      ctx.lineTo(node.x + node.r * 0.72, node.y - node.r * 0.72);
      ctx.lineWidth = 2.2;
      ctx.strokeStyle = css(theme.wave[1]);
      ctx.stroke();
    } else {
      ctx.fillStyle = css(tint);
      ctx.fill();
      ctx.lineWidth = node.kind === 'person' ? 0 : 2;
      if (node.kind !== 'person') {
        ctx.strokeStyle = css(kind);
        ctx.stroke();
      }
      // A goal shows the score it had before the shock until the wave reaches it.
      const score = node.kind === 'goal' && mark ? (impact && !revealed ? mark.scoreBefore : mark.score) : null;
      this.glyph(node, css(kind), node.kind === 'person' ? inkOn(kind) : css(kind), mark, score);
    }

    // ----- Impact ring, burst and badge.
    if (revealed && impact) {
      const wave = Math.min(3, impact.wave);
      const colour = theme.wave[wave]!;
      const resolved = heal?.state === 'resolved';
      if (!resolved) {
        const since = time - hitAt;
        if (Number.isFinite(since) && since < TIMING.burst && !this.reduced) {
          const p = since / TIMING.burst;
          this.waveRing(node, 1, colour, (1 - p) * 0.75, easeOut(p) * 34, 5 * (1 - p) + 1);
        }
        this.waveRing(node, wave, heal?.state === 'improved' ? theme.heal : colour, 1, 0, impact.epicentre ? 3.6 : 3);
        if (impact.epicentre) this.waveRing(node, 1, colour, 0.5, 6, 1.4);
        this.badge(node.x + node.r * 0.82, node.y - node.r * 0.82, impact.epicentre ? '!' : String(impact.wave), colour);
      }
    }
    if (heal && heal.state === 'resolved') {
      this.shape(node, 6);
      ctx.lineWidth = 3;
      ctx.strokeStyle = css(theme.heal);
      ctx.stroke();
      this.check(node.x + node.r * 0.82, node.y - node.r * 0.82, 8.5, theme.heal);
    }

    // ----- Fragility badges on units.
    if (scene.overlay && mark && !revealed) {
      if (mark.busFactor !== null && mark.busFactor <= 1 && node.kind !== 'goal') {
        this.pill(node.x - node.r * 0.9, node.y - node.r - 3, `BF ${mark.busFactor}`, theme.dangerSubtle, theme.danger, theme.danger);
      }
      if (mark.divergent) {
        const bx = node.x + node.r * 0.86;
        const by = node.y - node.r * 0.9;
        ctx.beginPath();
        ctx.moveTo(bx, by - 9);
        ctx.lineTo(bx + 9.5, by + 7);
        ctx.lineTo(bx - 9.5, by + 7);
        ctx.closePath();
        ctx.fillStyle = css(theme.warningBold);
        ctx.fill();
        ctx.lineWidth = 1.6;
        ctx.strokeStyle = css(theme.canvas);
        ctx.stroke();
        ctx.fillStyle = '#15171a';
        ctx.font = `800 10px ${theme.font}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('!', bx, by + 1.5);
      }
    }

    // ----- Selection and keyboard focus.
    if (node.id === scene.selectedId || node.id === this.focusId) {
      this.shape(node, revealed ? 12 : 5);
      ctx.lineWidth = 2.5 / Math.max(k, 0.6);
      ctx.strokeStyle = css(theme.focus);
      ctx.stroke();
    }

    // ----- Label.
    const lines: Array<{ text: string; colour: string; weight: number; size: number }> = [];
    const important = emphasised || revealed || !!heal || (scene.matches?.has(node.id) ?? false) || (this.chainSet?.has(node.id) ?? false);
    const dense = this.nodes.length > 120;
    let name: string[] = [];
    // A small preview keeps text for the epicentre and the goals only; rings and wave badges carry the rest.
    const compact = scene.compact === true;
    const quiet = compact && node.kind !== 'goal' && !(impact?.epicentre ?? false);
    const full = (): string[] => this.cached(`${node.id}|w`, () => wrap(node.label, LABEL_WIDTH[node.kind]).join('\n')).split('\n');
    if (node.kind === 'issue') {
      name = k >= 1.2 || emphasised ? full() : [node.short];
      if (dense && k < 0.7 && !emphasised) name = [];
    } else if (node.kind === 'doc') {
      name = k >= 0.5 || important ? full() : [];
    } else if (k >= 0.3 || important) {
      name = full();
    }
    if (quiet) name = [];
    else if (compact && node.kind === 'goal') name = [node.node.key ?? truncate(node.label, 16)];
    const strong = node.kind === 'person' || node.kind === 'epic' || node.kind === 'goal' || node.kind === 'team';
    for (const line of name) {
      lines.push({
        text: line,
        colour: css(ghost ? theme.textSubtlest : theme.text, alpha),
        weight: strong ? 600 : 500,
        size: fontPx * (node.kind === 'goal' ? 1.06 : 1),
      });
    }
    // Issues sit close together, so they carry the short form of a tag unless zoomed in or in focus.
    const brief = compact || (node.kind === 'issue' && !emphasised && k < 1.2);
    if (quiet) {
      // Nothing more: the ring pattern and the numbered badge carry the wave.
    } else if (heal) {
      const text = brief ? heal.short : heal.tag;
      if (text) {
        lines.push({ text, colour: css(heal.state === 'unchanged' ? theme.waveInk[Math.min(3, impact?.wave ?? 1)]! : theme.healInk, alpha), weight: 700, size: fontPx * 0.94 });
      }
    } else if (revealed && impact) {
      lines.push({ text: brief ? impact.short : impact.tag, colour: css(theme.waveInk[Math.min(3, impact.wave)]!, alpha), weight: 700, size: fontPx * 0.94 });
    } else if (scene.overlay && mark && name.length > 0) {
      if (mark.spofCount > 0 && !ghost) {
        lines.push({ text: `sole holder of ${mark.spofCount}`, colour: css(theme.danger, alpha), weight: 700, size: fontPx * 0.92 });
      } else if (mark.divergent) {
        lines.push({ text: 'changed, not reviewed', colour: css(theme.warning, alpha), weight: 700, size: fontPx * 0.92 });
      }
    }
    if (lines.length > 0) {
      const below = node.kind === 'team' ? node.r * 0.66 : node.r;
      const ringRoom = revealed || heal || (scene.overlay && mark && mark.spofCount > 0) ? 9 : 0;
      this.text(lines, node.x, node.y + below + 5 + ringRoom, alpha);
      if (ghost && name.length > 0) {
        // Strike the name of a person who is gone.
        ctx.font = `600 ${fontPx}px ${theme.font}`;
        const w = ctx.measureText(name[0]!).width;
        const y = node.y + below + 5 + ringRoom + fontPx * 0.56;
        ctx.beginPath();
        ctx.moveTo(node.x - w / 2, y);
        ctx.lineTo(node.x + w / 2, y);
        ctx.lineWidth = 1.2;
        ctx.strokeStyle = css(theme.textSubtlest, alpha);
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;
  }
}
