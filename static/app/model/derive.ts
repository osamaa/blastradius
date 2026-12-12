/**
 * Turns engine output into what the three surfaces draw. Pure functions, no
 * DOM: everything here re-labels, groups or selects values the engine
 * returned. Nothing in this file produces a metric of its own.
 */

import { DEMO_PRESETS } from '../../../src/data/demo-org';
import { metricsBar } from '../../../src/engine';
import type {
  DataSource,
  GraphNode,
  ImpactKind,
  ImpactedNode,
  Metrics,
  MetricsBarRow,
  NodeId,
  NodeKind,
  OrgGraph,
  PlanAction,
  RescuePlan,
  Shock,
  SimulationResult,
  StateSnapshot,
} from '../../../src/engine';
import type { DocHandoffItem, GraphOrigin, HandoverTaskItem, ReassignItem, RecoveryBrief } from '../data/types';
import type { HealMark, ImpactMark, NodeMark } from '../graph/GraphView';

export const KIND_LABEL: Record<NodeKind, { one: string; many: string }> = {
  person: { one: 'Person', many: 'People' },
  team: { one: 'Team', many: 'Teams' },
  epic: { one: 'Epic', many: 'Epics' },
  issue: { one: 'Issue', many: 'Issues' },
  doc: { one: 'Confluence spec', many: 'Confluence specs' },
  goal: { one: 'Goal', many: 'Goals' },
};

/** The five filter groups of the canvas. Epics and issues are filtered together. */
export const FILTER_GROUPS: Array<{ id: string; label: string; kinds: NodeKind[] }> = [
  { id: 'people', label: 'People', kinds: ['person'] },
  { id: 'teams', label: 'Teams', kinds: ['team'] },
  { id: 'work', label: 'Epics & issues', kinds: ['epic', 'issue'] },
  { id: 'docs', label: 'Confluence specs', kinds: ['doc'] },
  { id: 'goals', label: 'Goals', kinds: ['goal'] },
];

export const SOURCE_LABEL: Record<DataSource, string> = {
  'teamwork-graph': 'Teamwork Graph',
  jira: 'Jira',
  confluence: 'Confluence',
  demo: 'Demo data',
};

export const IMPACT_WORD: Record<ImpactKind, string> = {
  removed: 'removed',
  unavailable: 'out of office',
  slipped: 'slipped',
  capacity_cut: 'capacity cut',
  capacity_reduced: 'less capacity',
  orphaned: 'no owner',
  stalled: 'stalled',
  blocked: 'blocked',
  delayed: 'delayed',
  orphaned_doc: 'orphaned',
  knowledge_loss: 'lost its main author',
  at_risk: 'at risk',
};

export function nodeMap(graph: OrgGraph | null | undefined): Map<NodeId, GraphNode> {
  const map = new Map<NodeId, GraphNode>();
  for (const node of graph?.nodes ?? []) if (node && typeof node.id === 'string') map.set(node.id, node);
  return map;
}

export function nodeTitle(node: GraphNode | undefined): string {
  if (!node) return 'Unknown item';
  return (node.label ?? '').trim() || node.key || 'Untitled';
}

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** Ship Confidence bands used for wording and tone. Display only: the score itself is the engine's. */
export const VERDICT_BANDS = { onTrack: 75, atRisk: 50 } as const;

export type Tone = 'good' | 'warn' | 'bad';

export function scoreTone(score: number): Tone {
  return score >= VERDICT_BANDS.onTrack ? 'good' : score >= VERDICT_BANDS.atRisk ? 'warn' : 'bad';
}

export function verdictOf(score: number): { tone: Tone; label: string } {
  const tone = scoreTone(score);
  return { tone, label: tone === 'good' ? 'On track' : tone === 'warn' ? 'At risk' : 'Critical' };
}

export function sourceCounts(graph: OrgGraph | null | undefined): Array<{ source: DataSource; nodes: number; edges: number }> {
  const order: DataSource[] = ['teamwork-graph', 'jira', 'confluence', 'demo'];
  const counts = new Map<DataSource, { nodes: number; edges: number }>();
  const bump = (source: unknown, key: 'nodes' | 'edges'): void => {
    const s = order.includes(source as DataSource) ? (source as DataSource) : null;
    if (!s) return;
    if (!counts.has(s)) counts.set(s, { nodes: 0, edges: 0 });
    counts.get(s)![key] += 1;
  };
  for (const node of graph?.nodes ?? []) bump(node?.source, 'nodes');
  for (const edge of graph?.edges ?? []) bump(edge?.source, 'edges');
  return order.filter((s) => counts.has(s)).map((source) => ({ source, ...counts.get(source)! }));
}

export function originLabel(origin: GraphOrigin): string {
  switch (origin) {
    case 'live':
      return 'Live site data';
    case 'demo-seeded':
      return 'Seeded demo org';
    case 'demo-local':
      return 'Built-in demo';
    case 'fallback':
      return 'Fallback';
  }
}

// ---------------------------------------------------------------------------
// Shocks
// ---------------------------------------------------------------------------

function weeks(businessDays: number): string {
  if (businessDays % 5 === 0) {
    const w = businessDays / 5;
    return `${w} week${w === 1 ? '' : 's'}`;
  }
  return `${businessDays} business day${businessDays === 1 ? '' : 's'}`;
}

export function describeShock(graph: OrgGraph | null, shock: Shock): string {
  const nodes = nodeMap(graph);
  if (shock.type === 'remove_person') {
    const name = nodeTitle(nodes.get(shock.personId));
    const days = shock.outOfOfficeDays ?? 0;
    return days > 0 ? `${name} is out of office for ${weeks(days)}` : `${name} leaves`;
  }
  if (shock.type === 'slip') return `${nodeTitle(nodes.get(shock.nodeId))} slips ${weeks(shock.businessDays)}`;
  return `${nodeTitle(nodes.get(shock.teamId))} loses ${shock.percent}% of its capacity`;
}

export function shockTargetId(shock: Shock): NodeId {
  return shock.type === 'remove_person' ? shock.personId : shock.type === 'slip' ? shock.nodeId : shock.teamId;
}

/** What dropping a node into the Blast Zone does. Null for kinds that cannot be shocked directly. */
export function defaultShockFor(node: GraphNode | undefined): Shock | null {
  if (!node) return null;
  if (node.kind === 'person') return { type: 'remove_person', personId: node.id };
  if (node.kind === 'epic' || node.kind === 'issue') return { type: 'slip', nodeId: node.id, businessDays: 10 };
  if (node.kind === 'team') return { type: 'cut_capacity', teamId: node.id, percent: 50 };
  return null;
}

/** One shock per target: a new shock on the same target replaces the old one. */
export function mergeShock(shocks: readonly Shock[], next: Shock): Shock[] {
  const target = shockTargetId(next);
  return [...shocks.filter((s) => shockTargetId(s) !== target), next];
}

export function sameShocks(a: readonly Shock[], b: readonly Shock[]): boolean {
  const key = (s: Shock): string => JSON.stringify(s, Object.keys(s).sort());
  if (a.length !== b.length) return false;
  const left = a.map(key).sort();
  const right = b.map(key).sort();
  return left.every((value, i) => value === right[i]);
}

export function scenarioName(graph: OrgGraph | null, shocks: readonly Shock[]): string {
  const preset = DEMO_PRESETS.find((p) => sameShocks(p.shocks, shocks));
  if (preset) return preset.name;
  if (shocks.length === 0) return 'Baseline';
  const parts = shocks.map((s) => describeShock(graph, s));
  return parts.length <= 2 ? parts.join(' + ') : `${parts[0]} + ${parts.length - 1} more`;
}

// ---------------------------------------------------------------------------
// Canvas marks
// ---------------------------------------------------------------------------

export function buildMarks(graph: OrgGraph, shown: StateSnapshot, baseline: StateSnapshot): Map<NodeId, NodeMark> {
  const marks = new Map<NodeId, NodeMark>();
  const get = (id: NodeId): NodeMark => {
    let mark = marks.get(id);
    if (!mark) {
      mark = { spofCount: 0, busFactor: null, divergent: false, score: null, scoreBefore: null };
      marks.set(id, mark);
    }
    return mark;
  };
  const ids = new Set(graph.nodes.map((n) => n.id));
  for (const spof of shown.spofs) if (ids.has(spof.personId)) get(spof.personId).spofCount = spof.holds.length;
  for (const entry of shown.busFactors) if (ids.has(entry.nodeId)) get(entry.nodeId).busFactor = entry.busFactor;
  for (const d of shown.divergences) if (ids.has(d.docId)) get(d.docId).divergent = true;
  for (const goal of shown.goals) if (ids.has(goal.goalId)) get(goal.goalId).score = goal.confidence.score;
  for (const goal of baseline.goals) if (ids.has(goal.goalId)) get(goal.goalId).scoreBefore = goal.confidence.score;
  return marks;
}

export function impactTag(impact: ImpactedNode, shocks: readonly Shock[]): string {
  if (impact.wave === 0) {
    const shock = shocks.find((s) => shockTargetId(s) === impact.nodeId);
    if (shock?.type === 'remove_person') return (shock.outOfOfficeDays ?? 0) > 0 ? `out ${shock.outOfOfficeDays}d` : 'removed';
    if (shock?.type === 'slip') return `slips +${shock.businessDays}d`;
    if (shock?.type === 'cut_capacity') return `−${shock.percent}% capacity`;
  }
  const word = IMPACT_WORD[impact.kind];
  return impact.slipDays > 0 ? `${word} +${impact.slipDays}d` : word;
}

/** The tag in a few characters, for nodes that sit close together on the canvas. */
export function impactShortTag(impact: ImpactedNode, shocks: readonly Shock[]): string {
  if (impact.wave === 0) return impactTag(impact, shocks);
  if (impact.slipDays > 0) return `+${impact.slipDays}d`;
  return impact.kind === 'knowledge_loss' ? 'lost author' : IMPACT_WORD[impact.kind];
}

export function buildImpactMarks(result: SimulationResult): Map<NodeId, ImpactMark> {
  const marks = new Map<NodeId, ImpactMark>();
  for (const impact of result.impacts) {
    marks.set(impact.nodeId, {
      wave: impact.wave,
      epicentre: impact.wave === 0,
      tag: impactTag(impact, result.shocks),
      short: impactShortTag(impact, result.shocks),
    });
  }
  return marks;
}

export function ghostsOf(shocks: readonly Shock[]): Set<NodeId> {
  const out = new Set<NodeId>();
  for (const shock of shocks) if (shock.type === 'remove_person' && !((shock.outOfOfficeDays ?? 0) > 0)) out.add(shock.personId);
  return out;
}

/** How each impacted node fares once the approved actions are applied. Compares engine snapshots only. */
export function buildHealMarks(result: SimulationResult, healed: StateSnapshot): Map<NodeId, HealMark> {
  const marks = new Map<NodeId, HealMark>();
  const stuckHealed = new Set<NodeId>([...healed.blockedItemIds, ...healed.orphanedItemIds, ...healed.stalledItemIds]);
  const stuckShocked = new Set<NodeId>([...result.shocked.blockedItemIds, ...result.shocked.orphanedItemIds, ...result.shocked.stalledItemIds]);
  const orphanDocsHealed = new Set(healed.orphanedDocIds);
  const busHealed = new Map(healed.busFactors.map((b) => [b.nodeId, b.busFactor]));
  const busShocked = new Map(result.shocked.busFactors.map((b) => [b.nodeId, b.busFactor]));
  for (const impact of result.impacts) {
    const id = impact.nodeId;
    if (impact.wave === 0 || impact.nodeKind === 'person' || impact.nodeKind === 'team') continue;
    let state: HealMark['state'] = 'unchanged';
    let tag = impactTag(impact, result.shocks);
    let short = impactShortTag(impact, result.shocks);
    if (impact.nodeKind === 'doc') {
      const lostAuthor = impact.kind === 'knowledge_loss';
      // A page that lost its main author only counts as covered when the plan raised its bus factor
      // above what the shock left; an orphaned page when it has an active contributor again.
      const ok = lostAuthor ? (busHealed.get(id) ?? 0) > (busShocked.get(id) ?? 0) : !orphanDocsHealed.has(id);
      if (ok) {
        state = 'resolved';
        tag = lostAuthor ? 'covered again' : 'has an owner';
        short = tag;
      }
    } else {
      const before = result.baseline.schedule[id]?.finishDay;
      const after = healed.schedule[id]?.finishDay;
      const late = before !== undefined && after !== undefined ? Math.max(0, after - before) : impact.slipDays;
      const stuck = stuckHealed.has(id);
      if (late === 0 && !stuck) {
        state = 'resolved';
        tag = 'recovered';
        short = '';
      } else if (late < impact.slipDays || (stuckShocked.has(id) && !stuck)) {
        state = 'improved';
        tag = late > 0 ? `+${late}d (was +${impact.slipDays}d)` : 'unblocked';
        short = late > 0 ? `+${late}d` : 'unblocked';
      } else if (late !== impact.slipDays) {
        tag = `${IMPACT_WORD[impact.kind]} +${late}d`;
        short = `+${late}d`;
      }
    }
    marks.set(id, { state, tag, short });
  }
  return marks;
}

// ---------------------------------------------------------------------------
// Rescue plan
// ---------------------------------------------------------------------------

/** Selection that respects prerequisites: an action whose prerequisite is not approved is dropped. */
export function effectiveSelection(plan: Pick<RescuePlan, 'actions'>, approved: ReadonlySet<string>): string[] {
  const out: string[] = [];
  for (const action of plan.actions) {
    if (!approved.has(action.id)) continue;
    if (action.dependsOn.every((dep) => approved.has(dep))) out.push(action.id);
  }
  return out;
}

export interface PlanGroup {
  /** The main action: a reassignment, a split, a doc handoff. */
  main: PlanAction;
  /** Handover tasks that depend on it. */
  followUps: PlanAction[];
}

export function groupPlan(plan: Pick<RescuePlan, 'actions'>): PlanGroup[] {
  const groups: PlanGroup[] = [];
  const byMain = new Map<string, PlanGroup>();
  for (const action of plan.actions) {
    if (action.dependsOn.length === 0) {
      const group: PlanGroup = { main: action, followUps: [] };
      groups.push(group);
      byMain.set(action.id, group);
    }
  }
  for (const action of plan.actions) {
    if (action.dependsOn.length === 0) continue;
    const parent = byMain.get(action.dependsOn[0]!);
    if (parent) parent.followUps.push(action);
    else groups.push({ main: action, followUps: [] });
  }
  return groups;
}

export function healEdgesOf(plan: Pick<RescuePlan, 'actions'>, selected: readonly string[]): Array<{ fromId: NodeId; toId: NodeId }> {
  const chosen = new Set(selected);
  const out: Array<{ fromId: NodeId; toId: NodeId }> = [];
  for (const action of plan.actions) {
    if (!chosen.has(action.id)) continue;
    if (action.type === 'reassign_issue') out.push({ fromId: action.issueId, toId: action.toPersonId });
    else if (action.type === 'doc_handoff') out.push({ fromId: action.docId, toId: action.toPersonId });
    else if (action.type === 'split_task') {
      for (const part of action.parts) if (part.personId !== action.fromPersonId) out.push({ fromId: action.issueId, toId: part.personId });
    }
  }
  return out;
}

export interface WriteBack {
  reassign: ReassignItem[];
  docHandoffs: DocHandoffItem[];
  handover: HandoverTaskItem[];
}

export function writeBackOf(graph: OrgGraph, plan: Pick<RescuePlan, 'actions'>, selected: readonly string[]): WriteBack {
  const nodes = nodeMap(graph);
  const chosen = new Set(selected);
  const name = (id: NodeId | null): string | null => (id ? nodeTitle(nodes.get(id)) : null);
  const out: WriteBack = { reassign: [], docHandoffs: [], handover: [] };
  for (const action of plan.actions) {
    if (!chosen.has(action.id)) continue;
    if (action.type === 'reassign_issue') {
      out.reassign.push({
        actionId: action.id,
        kind: 'reassign',
        issueId: action.issueId,
        issueKey: action.issueKey,
        issueTitle: nodeTitle(nodes.get(action.issueId)),
        role: action.role,
        fromPersonId: action.fromPersonId,
        fromPersonName: name(action.fromPersonId),
        to: [{ personId: action.toPersonId, personName: name(action.toPersonId) ?? 'Unknown', effortDays: action.effortDaysAfter, title: nodeTitle(nodes.get(action.issueId)) }],
        comment: action.comment,
      });
    } else if (action.type === 'split_task') {
      out.reassign.push({
        actionId: action.id,
        kind: 'split',
        issueId: action.issueId,
        issueKey: action.issueKey,
        issueTitle: nodeTitle(nodes.get(action.issueId)),
        role: 'assignee',
        fromPersonId: action.fromPersonId,
        fromPersonName: name(action.fromPersonId),
        to: action.parts.map((part) => ({ personId: part.personId, personName: name(part.personId) ?? 'Unknown', effortDays: part.effortDays, title: part.title })),
        comment: action.comment,
      });
    } else if (action.type === 'doc_handoff') {
      out.docHandoffs.push({
        actionId: action.id,
        docId: action.docId,
        docTitle: nodeTitle(nodes.get(action.docId)),
        fromPersonId: action.fromPersonId,
        toPersonId: action.toPersonId,
        toPersonName: name(action.toPersonId) ?? 'Unknown',
        note: action.note,
      });
    } else {
      out.handover.push({
        actionId: action.id,
        title: action.title,
        description: action.description,
        linkedIssueId: action.linkedIssueId,
        linkedIssueKey: action.linkedIssueKey,
        assigneeId: action.assigneeId,
        assigneeName: name(action.assigneeId) ?? 'Unknown',
        estimateDays: action.estimateDays,
        labels: action.labels,
      });
    }
  }
  return out;
}

export const BRIEF_TITLE = 'BlastRadius Executive Recovery Brief';

export function buildBrief(input: {
  graph: OrgGraph;
  origin: GraphOrigin;
  result: SimulationResult;
  plan: RescuePlan;
  selected: readonly string[];
  healed: StateSnapshot;
  generatedAt: string;
}): RecoveryBrief {
  const { graph, result, plan, healed } = input;
  const nodes = nodeMap(graph);
  const chosen = new Set(input.selected);
  const name = scenarioName(graph, result.shocks);
  const goalOf = (snapshot: StateSnapshot, id: NodeId) => snapshot.goals.find((g) => g.goalId === id);
  const ownership: RecoveryBrief['ownership'] = [];
  for (const action of plan.actions) {
    if (!chosen.has(action.id)) continue;
    if (action.type === 'reassign_issue') {
      ownership.push({
        actionId: action.id,
        item: nodeTitle(nodes.get(action.issueId)),
        key: action.issueKey,
        change: action.role === 'owner' ? 'New owner' : 'Reassigned',
        from: action.fromPersonId ? nodeTitle(nodes.get(action.fromPersonId)) : null,
        to: nodeTitle(nodes.get(action.toPersonId)),
        rationale: action.candidate.rationale,
      });
    } else if (action.type === 'split_task') {
      ownership.push({
        actionId: action.id,
        item: nodeTitle(nodes.get(action.issueId)),
        key: action.issueKey,
        change: 'Split',
        from: action.fromPersonId ? nodeTitle(nodes.get(action.fromPersonId)) : null,
        to: action.parts.map((p) => `${nodeTitle(nodes.get(p.personId))} (${p.effortDays}d)`).join(' + '),
        rationale: action.parts.map((p) => p.candidate?.rationale).filter((r): r is string => !!r).join(' '),
      });
    } else if (action.type === 'doc_handoff') {
      ownership.push({
        actionId: action.id,
        item: nodeTitle(nodes.get(action.docId)),
        key: null,
        change: 'Page handed over',
        from: action.fromPersonId ? nodeTitle(nodes.get(action.fromPersonId)) : null,
        to: nodeTitle(nodes.get(action.toPersonId)),
        rationale: action.candidate.rationale,
      });
    }
  }
  const cascades = [...result.impacts]
    .filter((i) => i.wave > 0)
    .sort((a, b) => b.slipDays - a.slipDays || b.causalChain.length - a.causalChain.length || (a.nodeId < b.nodeId ? -1 : 1))
    .slice(0, 3)
    .map((i) => i.causalChain.map((step) => step.reason));
  return {
    title: `${BRIEF_TITLE}: ${name}`,
    scenarioName: name,
    generatedAt: input.generatedAt,
    referenceDate: result.referenceDate,
    graphName: graph.name ?? null,
    origin: input.origin,
    shocks: result.shocks.map((s) => `${describeShock(graph, s)}.`),
    metrics: metricsBar(result.baseline.metrics, result.shocked.metrics, healed.metrics),
    goals: result.baseline.goals.map((g) => {
      const s = goalOf(result.shocked, g.goalId) ?? g;
      const h = goalOf(healed, g.goalId) ?? s;
      const node = nodes.get(g.goalId);
      return {
        goalId: g.goalId,
        name: nodeTitle(node),
        key: node?.key ?? null,
        targetDate: g.targetDate,
        confidence: { baseline: g.confidence.score, shocked: s.confidence.score, healed: h.confidence.score },
        projectedFinish: { baseline: g.projectedFinishDate, shocked: s.projectedFinishDate, healed: h.projectedFinishDate },
        slipDays: { baseline: g.slipDays, shocked: s.slipDays, healed: h.slipDays },
      };
    }),
    ownership,
    decisionLog: plan.actions.map((a) => ({ actionId: a.id, summary: a.summary, decision: chosen.has(a.id) ? ('approved' as const) : ('declined' as const) })),
    unresolved: plan.unresolved.map((u) => ({ item: nodeTitle(nodes.get(u.nodeId)), reason: u.reason })),
    notes: plan.notes,
    topCascades: cascades,
  };
}

// ---------------------------------------------------------------------------
// Diff bar
// ---------------------------------------------------------------------------

/** The five headline metrics of the Before / Shocked / Healed bar, in display order. */
export const HEADLINE_METRICS: Array<keyof Metrics> = ['shipConfidence', 'blockedItems', 'orphanedDocs', 'projectedSlipDays', 'spofCount'];

export function headlineRows(rows: MetricsBarRow[]): MetricsBarRow[] {
  return HEADLINE_METRICS.map((key) => rows.find((r) => r.key === key)).filter((r): r is MetricsBarRow => !!r);
}

export function metricUnit(row: Pick<MetricsBarRow, 'key'>): string {
  return row.key === 'projectedSlipDays' ? 'd' : '';
}

/** Is `value` better or worse than `reference` for this metric? */
export function direction(row: Pick<MetricsBarRow, 'higherIsBetter'>, value: number, reference: number): 'better' | 'worse' | 'same' {
  if (value === reference) return 'same';
  return value > reference === row.higherIsBetter ? 'better' : 'worse';
}

/** ISO date -> "21 Jan 2027". Pure string work, no time zones. */
export function formatDate(iso: string | null | undefined): string {
  if (!iso) return 'no date';
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!match) return iso;
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${Number(match[3])} ${months[Number(match[2]) - 1] ?? ''} ${match[1]}`;
}

/** Effort in days with at most one decimal: 8.04 -> "8", 4.5 -> "4.5". */
export function days(value: number): string {
  return String(Math.round(value * 10) / 10);
}

export function percent(value: number): string {
  return `${Math.round(value * 100)}%`;
}
