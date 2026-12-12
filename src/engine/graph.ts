/**
 * Graph indexing, defaults and small helpers shared by the whole engine.
 *
 * `buildIndex` is the single place where untrusted input is sanitised: after
 * it, the rest of the engine can assume every relation points at an existing
 * node of the right kind.
 */

import { DEFAULT_REFERENCE_DATE, toDayNumber } from './dates';
import type {
  DocNode,
  EdgeType,
  EngineParams,
  EpicNode,
  GoalNode,
  GraphEdge,
  GraphNode,
  IsoDate,
  IssueNode,
  NodeId,
  NodeKind,
  OrgGraph,
  PersonNode,
  Priority,
  SimulateOptions,
  TeamNode,
  WorkNode,
  WorkStatus,
} from './types';

export const DEFAULT_PARAMS: EngineParams = {
  defaultCapacityDaysPerWeek: 5,
  defaultIssueEffortDays: 3,
  defaultEpicEffortDays: 5,
  planningHorizonDays: 20,
  minVelocity: 0.1,
  orphanPickupDelayDays: 10,
  coldRampUpFactor: 1.5,
  minRampUpFactor: 1.1,
  externalBlockDelayDays: 5,
  contributorActiveWindowDays: 180,
  ownerContributionWeight: 3,
  assigneeContributionWeight: 3,
  busFactorThreshold: 0.5,
  scheduleBufferKnee: 0.8,
  scheduleZeroAt: 1.5,
  confidenceWeights: { schedule: 0.4, flow: 0.25, resilience: 0.15, docs: 0.1, alignment: 0.1 },
  maxWaves: 3,
};

/** UI presets for the slip shock, in business days. */
export const SLIP_PRESETS = { '+1w': 5, '+2w': 10, '+4w': 20 } as const;
/** UI presets for the capacity-cut shock, in percent. */
export const CAPACITY_CUT_PRESETS = [25, 50, 75] as const;

export const PRIORITY_WEIGHT: Record<Priority, number> = { low: 1, medium: 2, high: 3, critical: 4 };

function positive(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback;
}

/** Merge user overrides into the defaults, ignoring anything that is not a usable number. */
export function resolveParams(overrides?: SimulateOptions['params'] | null): EngineParams {
  const d = DEFAULT_PARAMS;
  const o = overrides ?? {};
  const w = o.confidenceWeights ?? {};
  const nonNegative = (value: unknown, fallback: number): number =>
    typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback;
  const weights = {
    schedule: nonNegative(w.schedule, d.confidenceWeights.schedule),
    flow: nonNegative(w.flow, d.confidenceWeights.flow),
    resilience: nonNegative(w.resilience, d.confidenceWeights.resilience),
    docs: nonNegative(w.docs, d.confidenceWeights.docs),
    alignment: nonNegative(w.alignment, d.confidenceWeights.alignment),
  };
  const total = weights.schedule + weights.flow + weights.resilience + weights.docs + weights.alignment;
  const confidenceWeights =
    total > 0
      ? {
          schedule: weights.schedule / total,
          flow: weights.flow / total,
          resilience: weights.resilience / total,
          docs: weights.docs / total,
          alignment: weights.alignment / total,
        }
      : { ...d.confidenceWeights };
  const knee = positive(o.scheduleBufferKnee, d.scheduleBufferKnee);
  const zeroAt = positive(o.scheduleZeroAt, d.scheduleZeroAt);
  return {
    defaultCapacityDaysPerWeek: positive(o.defaultCapacityDaysPerWeek, d.defaultCapacityDaysPerWeek),
    defaultIssueEffortDays: positive(o.defaultIssueEffortDays, d.defaultIssueEffortDays),
    defaultEpicEffortDays: positive(o.defaultEpicEffortDays, d.defaultEpicEffortDays),
    planningHorizonDays: positive(o.planningHorizonDays, d.planningHorizonDays),
    minVelocity: Math.min(1, positive(o.minVelocity, d.minVelocity)),
    orphanPickupDelayDays: nonNegative(o.orphanPickupDelayDays, d.orphanPickupDelayDays),
    coldRampUpFactor: Math.max(1, positive(o.coldRampUpFactor, d.coldRampUpFactor)),
    minRampUpFactor: Math.max(1, positive(o.minRampUpFactor, d.minRampUpFactor)),
    externalBlockDelayDays: nonNegative(o.externalBlockDelayDays, d.externalBlockDelayDays),
    contributorActiveWindowDays: positive(o.contributorActiveWindowDays, d.contributorActiveWindowDays),
    ownerContributionWeight: nonNegative(o.ownerContributionWeight, d.ownerContributionWeight),
    assigneeContributionWeight: nonNegative(o.assigneeContributionWeight, d.assigneeContributionWeight),
    busFactorThreshold: Math.min(0.99, positive(o.busFactorThreshold, d.busFactorThreshold)),
    scheduleBufferKnee: knee,
    scheduleZeroAt: zeroAt > knee ? zeroAt : knee + 0.7,
    confidenceWeights,
    maxWaves: Math.max(1, Math.floor(positive(o.maxWaves, d.maxWaves))),
  };
}

export function emptyGraph(referenceDate: IsoDate = DEFAULT_REFERENCE_DATE): OrgGraph {
  return { schemaVersion: 1, referenceDate, nodes: [], edges: [] };
}

/** Deterministic id for an edge; ingestion code can use it to stay consistent with the demo data. */
export function makeEdgeId(type: EdgeType, from: NodeId, to: NodeId | null): string {
  return `${type}:${from}->${to ?? 'null'}`;
}

/** Deep copy of a graph (nodes and edges are flat records, so a shallow copy of each is a deep copy). */
export function cloneGraph(graph: OrgGraph): OrgGraph {
  const nodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
  const edges = Array.isArray(graph?.edges) ? graph.edges : [];
  return {
    schemaVersion: 1,
    referenceDate: graph?.referenceDate ?? DEFAULT_REFERENCE_DATE,
    ...(graph?.name !== undefined ? { name: graph.name } : {}),
    nodes: nodes.filter((n) => n && typeof n === 'object').map((n) => ({ ...n })),
    edges: edges.filter((e) => e && typeof e === 'object').map((e) => ({ ...e })),
  };
}

/**
 * Copy of a graph that shares the node and edge objects with the original.
 * Safe as long as the caller replaces (never mutates) the objects it changes;
 * `ownNode` does that for nodes.
 */
export function shallowCloneGraph(graph: OrgGraph): OrgGraph {
  const nodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
  const edges = Array.isArray(graph?.edges) ? graph.edges : [];
  return {
    schemaVersion: 1,
    referenceDate: graph?.referenceDate ?? DEFAULT_REFERENCE_DATE,
    ...(graph?.name !== undefined ? { name: graph.name } : {}),
    nodes: nodes.filter((n) => n && typeof n === 'object'),
    edges: edges.filter((e) => e && typeof e === 'object'),
  };
}

/** Replace a node of a shallow clone with a private copy and return it (undefined when missing). */
export function ownNode(graph: OrgGraph, id: NodeId): GraphNode | undefined {
  const at = graph.nodes.findIndex((n) => n.id === id);
  if (at < 0) return undefined;
  const copy = { ...graph.nodes[at]! };
  graph.nodes[at] = copy;
  return copy;
}

export function isWorkNode(node: GraphNode | undefined | null): node is WorkNode {
  return !!node && (node.kind === 'epic' || node.kind === 'issue');
}

const STATUSES: readonly WorkStatus[] = ['todo', 'in_progress', 'blocked', 'done'];
const PRIORITIES: readonly Priority[] = ['low', 'medium', 'high', 'critical'];

export function statusOf(node: { status?: WorkStatus | null }): WorkStatus {
  return node.status && STATUSES.includes(node.status) ? node.status : 'todo';
}

export function priorityOf(node: GraphNode): Priority {
  const p = (node as { priority?: Priority | null }).priority;
  return p && PRIORITIES.includes(p) ? p : 'medium';
}

export function priorityWeight(node: GraphNode): number {
  return PRIORITY_WEIGHT[priorityOf(node)];
}

/** Label for sentences: `"Summary" (KEY-1)` when there is a key. */
export function describeNode(node: GraphNode | undefined): string {
  if (!node) return 'an unknown item';
  if (node.kind === 'person' || node.kind === 'team') return node.label;
  return node.key ? `"${node.label}" (${node.key})` : `"${node.label}"`;
}

export interface EdgeRef {
  other: NodeId;
  edge: GraphEdge;
}

export interface GraphIndex {
  referenceDate: IsoDate;
  refDay: number;
  nodes: Map<NodeId, GraphNode>;
  edges: Map<string, GraphEdge>;
  persons: PersonNode[];
  teams: TeamNode[];
  epics: EpicNode[];
  issues: IssueNode[];
  docs: DocNode[];
  goals: GoalNode[];
  /** Issues plus epics without children: the nodes that carry effort. Sorted by id. */
  leaves: WorkNode[];
  leafIds: Set<NodeId>;
  /** work -> assignee (falls back to the owner when there is no assignee). */
  assignee: Map<NodeId, EdgeRef>;
  /** epic|issue|doc|goal -> accountable owner. */
  owner: Map<NodeId, EdgeRef>;
  teamsOfPerson: Map<NodeId, EdgeRef[]>;
  membersOfTeam: Map<NodeId, EdgeRef[]>;
  epicOfIssue: Map<NodeId, EdgeRef>;
  childrenOfEpic: Map<NodeId, EdgeRef[]>;
  blockersOf: Map<NodeId, EdgeRef[]>;
  dependentsOf: Map<NodeId, EdgeRef[]>;
  docsOfWork: Map<NodeId, EdgeRef[]>;
  worksOfDoc: Map<NodeId, EdgeRef[]>;
  goalsOfEpic: Map<NodeId, EdgeRef[]>;
  epicsOfGoal: Map<NodeId, EdgeRef[]>;
  teamOfNode: Map<NodeId, EdgeRef>;
  /** target (doc|epic|issue|goal) -> contributions. */
  contributionsTo: Map<NodeId, EdgeRef[]>;
  contributionsBy: Map<NodeId, EdgeRef[]>;
  /** person -> work nodes assigned to them (any status). */
  assignedWork: Map<NodeId, NodeId[]>;
  /** person -> nodes they own. */
  ownedNodes: Map<NodeId, EdgeRef[]>;
  /** original work item -> how many nodes it is split into (only present when split). */
  partsOfRoot: Map<NodeId, number>;
  warnings: string[];
}

const KIND_RULES: Record<EdgeType, { from: NodeKind[]; to: NodeKind[] }> = {
  member_of: { from: ['person'], to: ['team'] },
  assigned_to: { from: ['epic', 'issue'], to: ['person'] },
  owned_by: { from: ['epic', 'issue', 'doc', 'goal'], to: ['person'] },
  contributed_to: { from: ['person'], to: ['doc', 'epic', 'issue', 'goal'] },
  child_of: { from: ['issue'], to: ['epic'] },
  blocks: { from: ['epic', 'issue'], to: ['epic', 'issue'] },
  documents: { from: ['doc'], to: ['epic', 'issue'] },
  supports: { from: ['epic'], to: ['goal'] },
  owned_by_team: { from: ['epic', 'issue', 'doc', 'goal'], to: ['team'] },
};

const NODE_KINDS: readonly NodeKind[] = ['person', 'team', 'epic', 'issue', 'doc', 'goal'];

function pushRef(map: Map<NodeId, EdgeRef[]>, key: NodeId, ref: EdgeRef): void {
  const list = map.get(key);
  if (list) list.push(ref);
  else map.set(key, [ref]);
}

function byOther(a: EdgeRef, b: EdgeRef): number {
  return a.other < b.other ? -1 : a.other > b.other ? 1 : 0;
}

export function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Build the lookup structures for a graph. Never throws, whatever the input looks like. */
export function buildIndex(graph: OrgGraph | null | undefined): GraphIndex {
  const warnings: string[] = [];
  const rawNodes: unknown[] = Array.isArray(graph?.nodes) ? (graph as OrgGraph).nodes : [];
  const rawEdges: unknown[] = Array.isArray(graph?.edges) ? (graph as OrgGraph).edges : [];

  let referenceDate = typeof graph?.referenceDate === 'string' ? graph.referenceDate.slice(0, 10) : '';
  let refDay = toDayNumber(referenceDate);
  if (refDay === null) {
    warnings.push(`Missing or invalid referenceDate; using ${DEFAULT_REFERENCE_DATE}.`);
    referenceDate = DEFAULT_REFERENCE_DATE;
    refDay = toDayNumber(DEFAULT_REFERENCE_DATE) as number;
  }

  const nodes = new Map<NodeId, GraphNode>();
  let badNodes = 0;
  let duplicateNodes = 0;
  for (const raw of rawNodes) {
    const node = raw as GraphNode | null;
    if (!node || typeof node !== 'object' || typeof node.id !== 'string' || !NODE_KINDS.includes(node.kind)) {
      badNodes++;
      continue;
    }
    if (nodes.has(node.id)) {
      duplicateNodes++;
      continue;
    }
    nodes.set(node.id, node);
  }
  if (badNodes > 0) warnings.push(`Ignored ${badNodes} malformed node(s).`);
  if (duplicateNodes > 0) warnings.push(`Ignored ${duplicateNodes} node(s) with a duplicate id.`);

  const sorted = [...nodes.values()].sort((a, b) => compareIds(a.id, b.id));
  const persons = sorted.filter((n): n is PersonNode => n.kind === 'person');
  const teams = sorted.filter((n): n is TeamNode => n.kind === 'team');
  const epics = sorted.filter((n): n is EpicNode => n.kind === 'epic');
  const issues = sorted.filter((n): n is IssueNode => n.kind === 'issue');
  const docs = sorted.filter((n): n is DocNode => n.kind === 'doc');
  const goals = sorted.filter((n): n is GoalNode => n.kind === 'goal');

  const index: GraphIndex = {
    referenceDate,
    refDay,
    nodes,
    edges: new Map(),
    persons,
    teams,
    epics,
    issues,
    docs,
    goals,
    leaves: [],
    leafIds: new Set(),
    assignee: new Map(),
    owner: new Map(),
    teamsOfPerson: new Map(),
    membersOfTeam: new Map(),
    epicOfIssue: new Map(),
    childrenOfEpic: new Map(),
    blockersOf: new Map(),
    dependentsOf: new Map(),
    docsOfWork: new Map(),
    worksOfDoc: new Map(),
    goalsOfEpic: new Map(),
    epicsOfGoal: new Map(),
    teamOfNode: new Map(),
    contributionsTo: new Map(),
    contributionsBy: new Map(),
    assignedWork: new Map(),
    ownedNodes: new Map(),
    partsOfRoot: new Map(),
    warnings,
  };

  // Validate and de-duplicate edges. Nothing below depends on their order in the input: where only
  // one edge may win (one assignee, one owner, one parent epic, one team), the smallest target id does.
  const valid: GraphEdge[] = [];
  let dangling = 0;
  let wrongKind = 0;
  let malformed = 0;
  const seenPairs = new Set<string>();
  rawEdges.forEach((raw, position) => {
    const edge = raw as GraphEdge | null;
    if (!edge || typeof edge !== 'object' || typeof edge.type !== 'string' || !(edge.type in KIND_RULES)) {
      malformed++;
      return;
    }
    if (typeof edge.from !== 'string' || typeof edge.to !== 'string') {
      dangling++;
      return;
    }
    const from = nodes.get(edge.from);
    const to = nodes.get(edge.to);
    if (!from || !to) {
      dangling++;
      return;
    }
    const rule = KIND_RULES[edge.type];
    if (!rule.from.includes(from.kind) || !rule.to.includes(to.kind) || edge.from === edge.to) {
      wrongKind++;
      return;
    }
    const pair = `${edge.type}|${edge.from}|${edge.to}`;
    if (seenPairs.has(pair)) return;
    seenPairs.add(pair);
    const id = typeof edge.id === 'string' && edge.id.length > 0 ? edge.id : `${makeEdgeId(edge.type, edge.from, edge.to)}#${position}`;
    valid.push(id === edge.id ? edge : { ...edge, id });
  });
  if (malformed > 0) warnings.push(`Ignored ${malformed} malformed edge(s).`);
  if (dangling > 0) warnings.push(`Ignored ${dangling} edge(s) pointing at a null or unknown node.`);
  if (wrongKind > 0) warnings.push(`Ignored ${wrongKind} edge(s) connecting the wrong kinds of node.`);

  const assignedTo = new Map<NodeId, EdgeRef>();
  let extraAssignees = 0;
  /** Keep one target per source: the smallest id. Returns true when an edge was displaced or ignored. */
  const keepOne = (map: Map<NodeId, EdgeRef>, from: NodeId, ref: EdgeRef): boolean => {
    const current = map.get(from);
    if (!current) {
      map.set(from, ref);
      return false;
    }
    if (compareIds(ref.other, current.other) < 0) map.set(from, ref);
    return true;
  };
  for (const edge of valid) {
    index.edges.set(edge.id, edge);
    const from = edge.from;
    const to = edge.to as NodeId;
    switch (edge.type) {
      case 'member_of':
        pushRef(index.teamsOfPerson, from, { other: to, edge });
        pushRef(index.membersOfTeam, to, { other: from, edge });
        break;
      case 'assigned_to':
        if (keepOne(assignedTo, from, { other: to, edge })) extraAssignees++;
        break;
      case 'owned_by':
        keepOne(index.owner, from, { other: to, edge });
        break;
      case 'contributed_to':
        pushRef(index.contributionsTo, to, { other: from, edge });
        pushRef(index.contributionsBy, from, { other: to, edge });
        break;
      case 'child_of':
        keepOne(index.epicOfIssue, from, { other: to, edge });
        break;
      case 'blocks':
        pushRef(index.dependentsOf, from, { other: to, edge });
        pushRef(index.blockersOf, to, { other: from, edge });
        break;
      case 'documents':
        pushRef(index.worksOfDoc, from, { other: to, edge });
        pushRef(index.docsOfWork, to, { other: from, edge });
        break;
      case 'supports':
        pushRef(index.goalsOfEpic, from, { other: to, edge });
        pushRef(index.epicsOfGoal, to, { other: from, edge });
        break;
      case 'owned_by_team':
        keepOne(index.teamOfNode, from, { other: to, edge });
        break;
    }
  }
  for (const [from, ref] of index.owner) pushRef(index.ownedNodes, ref.other, { other: from, edge: ref.edge });
  for (const [from, ref] of index.epicOfIssue) pushRef(index.childrenOfEpic, ref.other, { other: from, edge: ref.edge });
  if (extraAssignees > 0) warnings.push(`Ignored ${extraAssignees} extra assignee edge(s); a work item has one assignee.`);

  for (const map of [
    index.teamsOfPerson,
    index.membersOfTeam,
    index.childrenOfEpic,
    index.blockersOf,
    index.dependentsOf,
    index.docsOfWork,
    index.worksOfDoc,
    index.goalsOfEpic,
    index.epicsOfGoal,
    index.contributionsTo,
    index.contributionsBy,
    index.ownedNodes,
  ]) {
    for (const list of map.values()) list.sort(byOther);
  }

  for (const node of sorted) {
    if (typeof node.derivedFrom === 'string' && nodes.has(node.derivedFrom)) {
      index.partsOfRoot.set(node.derivedFrom, (index.partsOfRoot.get(node.derivedFrom) ?? 1) + 1);
    }
  }

  // Leaves carry the effort: every issue, plus epics that have no child issue.
  for (const node of sorted) {
    if (node.kind === 'issue' || (node.kind === 'epic' && !index.childrenOfEpic.has(node.id))) {
      index.leaves.push(node);
      index.leafIds.add(node.id);
    }
  }
  // The assignee of a leaf is its `assigned_to` person, else its accountable owner.
  for (const leaf of index.leaves) {
    const ref = assignedTo.get(leaf.id) ?? index.owner.get(leaf.id);
    if (!ref) continue;
    index.assignee.set(leaf.id, ref);
    const list = index.assignedWork.get(ref.other);
    if (list) list.push(leaf.id);
    else index.assignedWork.set(ref.other, [leaf.id]);
  }
  return index;
}

/** Remaining effort of a leaf in working days, with the documented defaults. */
export function effortOf(node: WorkNode, params: EngineParams): number {
  if (statusOf(node) === 'done') return 0;
  const e = node.remainingEffortDays;
  if (typeof e === 'number' && Number.isFinite(e) && e >= 0) return e;
  return node.kind === 'epic' ? params.defaultEpicEffortDays : params.defaultIssueEffortDays;
}

export function isPersonActive(person: PersonNode | undefined): boolean {
  return !!person && person.active !== false;
}

export function capacityOf(person: PersonNode, params: EngineParams): number {
  const c = person.capacityDaysPerWeek;
  return typeof c === 'number' && Number.isFinite(c) && c >= 0 ? c : params.defaultCapacityDaysPerWeek;
}

export function baseLoadOf(person: PersonNode): number {
  const l = person.baseLoadDaysPerWeek;
  return typeof l === 'number' && Number.isFinite(l) && l >= 0 ? l : 0;
}

/** The epic a work node belongs to: itself for an epic, its parent for an issue. */
export function epicOf(index: GraphIndex, workId: NodeId): NodeId | null {
  const node = index.nodes.get(workId);
  if (!node) return null;
  if (node.kind === 'epic') return node.id;
  return index.epicOfIssue.get(workId)?.other ?? null;
}
