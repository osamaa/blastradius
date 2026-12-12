/**
 * Rebalance optimizer: propose a rescue plan for a shocked org, and apply it.
 *
 * RANKING A BACKUP. For a work item (or doc, or epic that lost its owner) and
 * a person, five signals in [0, 1] are read from the graph:
 *
 *   docContribution  0.30  their share of the knowledge of the docs linked to the item or
 *                          its epic, measured BEFORE the shocks (a 13% co-author stays at 13%
 *                          when the main author leaves)
 *   epicExperience   0.20  their share of the same epic before the shocks (open items,
 *                          ownership, past activity)
 *   domainExperience 0.10  0.5 for work in the same project key, +0.5 for the same component
 *   sameTeam         0.15  1 when they are on the team that owns the work
 *   headroom         0.25  how much of the item fits in their free capacity AFTER the shocks
 *                          and after everything the plan already gave them
 *
 *   score = 100 * weighted sum
 *
 * The first four make up "familiarity" (their weighted mean), which sets the
 * ramp-up the new owner pays: rampUp = 1.1 + (1.5 - 1.1) * (1 - familiarity).
 * Somebody removed, inactive or out of office is never a candidate. A person
 * is "familiar" with an item from a familiarity of 0.2, which being on the
 * owning team is enough for. Free time alone does not make somebody a good
 * backup, so people without context are a fallback, never a first choice.
 *
 * BUILDING THE PLAN.
 *  1. Orphaned work, global greedy: among all (item, person) pairs where the
 *     person is familiar and the ramped-up item fits in their headroom, take
 *     the best-scoring pair, book the effort against that person, repeat.
 *  2. What fits no familiar person: split it between two familiar people with
 *     partial headroom; failing that, give it to somebody with headroom but no
 *     context (a cold start, at the full 1.5x ramp-up, called out in the plan
 *     notes); if nobody at all has headroom, give it to the best-scoring
 *     person anyway, flag `overloadsAssignee` and say so.
 *  3. Repair, measured by re-running the simulation. For each assignment, try
 *     the familiar people that fit and score within 5 points of the chosen one
 *     (near-ties) and keep a swap when it lowers the objective: the ranking
 *     decides who, the simulation only breaks near-ties. The exception is an
 *     assignment that leaves the org worse off than not making it (a busy
 *     person's queue can be slower than waiting for a backfill): then every
 *     person who fits is tried, and if none helps the item is left in
 *     `unresolved` with the reason instead of being forced onto somebody.
 *  4. Crash the critical path: while a deliverable is still late, walk its
 *     binding chain and try moving or splitting each work item on it to people
 *     with headroom (familiar people first, cold starts only when no familiar
 *     move helps). An item the plan already reassigned can be split with a
 *     helper. Keep the single best move if it wins at least `minGainDays` for
 *     some late deliverable or brings one back on time. This is what helps
 *     after a slip or a capacity cut, where nothing is orphaned.
 *  5. Hand orphaned docs and ownerless epics to the best-scoring candidate;
 *     between near-ties, prefer the one that leaves fewer single points of
 *     failure.
 *
 * OBJECTIVE (lower is better), always computed by the engine on the candidate graph:
 *   sum over deliverables of priorityWeight/2 * business days past the commitment
 *   + 5 * orphaned items + 3 * overloaded people + 2 * orphaned docs + 2 * SPOF count
 *   + 0.05 * mean projected finish
 *
 *  6. Do no harm: if the finished plan would still score a lower Ship
 *     Confidence than doing nothing, the moves that cost the most are taken
 *     out (and listed in `unresolved`) until it does not.
 *
 * It is a heuristic (greedy plus local search), not an optimal assignment. The
 * healed numbers in the result are never estimated: they come from applying
 * the plan to a copy of the graph and re-running the same simulation.
 */

import { buildIndex, cloneGraph, compareIds, describeNode, effortOf, epicOf, makeEdgeId, ownNode, PRIORITY_WEIGHT, priorityOf, shallowCloneGraph, type GraphIndex } from './graph';
import { busFactorOf, round } from './fragility';
import { KIND_LEAF, MODE_ASSIGNED, isAvailable, type ShockState } from './schedule';
import { applyShocks, computeLightScenario, computeScenario, metricsBar, sampleSlips, slipDistribution, type LightScenario } from './simulate';
import type {
  AppliedPlan,
  CandidateBreakdown,
  CandidateScore,
  Commitments,
  CreateHandoverTaskAction,
  DocHandoffAction,
  EngineParams,
  GraphEdge,
  HealedMonteCarlo,
  MetricsBarRow,
  NodeId,
  OrgGraph,
  PlanAction,
  RebalanceOptions,
  RebalanceReason,
  ReassignIssueAction,
  RescuePlan,
  Shock,
  SimulationResult,
  SplitPart,
  SplitTaskAction,
  StateSnapshot,
  UnresolvedItem,
  WorkNode,
} from './types';

/** Weights of the candidate signals. They sum to 1. */
export const CANDIDATE_WEIGHTS: Readonly<CandidateBreakdown> = {
  docContribution: 0.3,
  epicExperience: 0.2,
  domainExperience: 0.1,
  sameTeam: 0.15,
  headroom: 0.25,
};

const FAMILIARITY_WEIGHT =
  CANDIDATE_WEIGHTS.docContribution +
  CANDIDATE_WEIGHTS.epicExperience +
  CANDIDATE_WEIGHTS.domainExperience +
  CANDIDATE_WEIGHTS.sameTeam;

/** Familiarity from which a person counts as having context on an item. Same team alone gives 0.2. */
export const FAMILIAR_THRESHOLD = 0.2;

/**
 * The ranking decides who gets the work. The simulation may overrule it only between near-ties:
 * candidates within this many score points of the best one.
 */
export const NEAR_TIE_POINTS = 5;

/** Free capacity a new doc owner / epic owner should have, in effort-days. Not booked as work. */
const DOC_HANDOFF_EFFORT_DAYS = 1;
const EPIC_OWNER_EFFORT_DAYS = 2;

const DEFAULTS: Required<RebalanceOptions> = {
  maxAlternatives: 3,
  crashCriticalPath: true,
  maxCrashMoves: 4,
  minGainDays: 1,
  minSplitEffortDays: 1,
  maxEvaluations: 400,
};

function resolveOptions(options?: RebalanceOptions | null): Required<RebalanceOptions> {
  const o = options ?? {};
  const num = (value: unknown, fallback: number, min: number): number =>
    typeof value === 'number' && Number.isFinite(value) && value >= min ? value : fallback;
  return {
    maxAlternatives: Math.floor(num(o.maxAlternatives, DEFAULTS.maxAlternatives, 0)),
    crashCriticalPath: o.crashCriticalPath !== false,
    maxCrashMoves: Math.floor(num(o.maxCrashMoves, DEFAULTS.maxCrashMoves, 0)),
    minGainDays: num(o.minGainDays, DEFAULTS.minGainDays, 0),
    minSplitEffortDays: num(o.minSplitEffortDays, DEFAULTS.minSplitEffortDays, 0.25),
    maxEvaluations: Math.floor(num(o.maxEvaluations, DEFAULTS.maxEvaluations, 0)),
  };
}

// ---------------------------------------------------------------------------
// Applying a plan
// ---------------------------------------------------------------------------

function replaceEdges(graph: OrgGraph, type: GraphEdge['type'], from: NodeId, to: NodeId): void {
  const source = graph.nodes.find((n) => n.id === from)?.source ?? 'demo';
  graph.edges = graph.edges.filter((e) => !(e.type === type && e.from === from));
  graph.edges.push({ id: makeEdgeId(type, from, to), type, from, to, source });
}

function isUsablePerson(graph: OrgGraph, personId: NodeId): boolean {
  const node = graph.nodes.find((n) => n.id === personId);
  return !!node && node.kind === 'person' && node.active !== false;
}

/** Apply one action to a graph that is already a private copy. Returns a reason when it cannot be applied. */
function applyAction(graph: OrgGraph, action: PlanAction): string | null {
  switch (action.type) {
    case 'create_handover_task':
      return null; // write-back artefact; its effort is already inside the reassigned item's ramp-up
    case 'reassign_issue': {
      const found = graph.nodes.find((n) => n.id === action.issueId);
      if (!found || (found.kind !== 'issue' && found.kind !== 'epic')) return 'The work item no longer exists.';
      if (!isUsablePerson(graph, action.toPersonId)) return 'The proposed owner is not an active person in the graph.';
      const node = action.role === 'owner' ? found : (ownNode(graph, found.id) as WorkNode);
      if (action.role === 'owner') {
        replaceEdges(graph, 'owned_by', node.id, action.toPersonId);
      } else {
        replaceEdges(graph, 'assigned_to', node.id, action.toPersonId);
        node.remainingEffortDays = action.effortDaysAfter;
      }
      return null;
    }
    case 'doc_handoff': {
      const node = graph.nodes.find((n) => n.id === action.docId);
      if (!node || node.kind !== 'doc') return 'The doc no longer exists.';
      if (!isUsablePerson(graph, action.toPersonId)) return 'The proposed owner is not an active person in the graph.';
      replaceEdges(graph, 'owned_by', node.id, action.toPersonId);
      return null;
    }
    case 'split_task': {
      const found = graph.nodes.find((n) => n.id === action.issueId);
      if (!found || (found.kind !== 'issue' && found.kind !== 'epic')) return 'The work item no longer exists.';
      if (action.parts.length < 2) return 'A split needs at least two parts.';
      for (const part of action.parts) {
        if (!isUsablePerson(graph, part.personId)) return 'One of the proposed owners is not an active person in the graph.';
      }
      const node = ownNode(graph, found.id) as WorkNode;
      const related = graph.edges.filter(
        (e) =>
          (e.from === node.id && (e.type === 'child_of' || e.type === 'blocks' || e.type === 'owned_by_team')) ||
          (e.to === node.id && (e.type === 'blocks' || e.type === 'documents')),
      );
      action.parts.forEach((part, position) => {
        const effort = round(part.effortDays * part.rampUpFactor, 2);
        if (position === 0) {
          node.remainingEffortDays = effort;
          replaceEdges(graph, 'assigned_to', node.id, part.personId);
          return;
        }
        if (graph.nodes.some((n) => n.id === part.nodeId)) return;
        graph.nodes.push({ ...node, id: part.nodeId, label: part.title, key: null, remainingEffortDays: effort, derivedFrom: node.id });
        for (const e of related) {
          const from = e.from === node.id ? part.nodeId : e.from;
          const to = e.to === node.id ? part.nodeId : e.to;
          graph.edges.push({ ...e, id: makeEdgeId(e.type, from, to), from, to });
        }
        replaceEdges(graph, 'assigned_to', part.nodeId, part.personId);
      });
      return null;
    }
  }
}

/**
 * Apply a rescue plan, or the subset of it a human approved, to a COPY of the
 * graph. `selectedActionIds` omitted (or null) means every action. An action
 * whose prerequisite was not selected is skipped and reported.
 */
export function applyPlan(
  graph: OrgGraph,
  plan: Pick<RescuePlan, 'actions'> | null | undefined,
  selectedActionIds?: readonly string[] | null,
): AppliedPlan {
  return applyPlanTo(cloneGraph(graph), plan, selectedActionIds);
}

/**
 * Same as `applyPlan`, on a copy the caller already made. The search uses a shallow copy: untouched
 * nodes and edges are shared with the input, changed ones are replaced (`ownNode`), never mutated.
 */
function applyPlanTo(
  copy: OrgGraph,
  plan: Pick<RescuePlan, 'actions'> | null | undefined,
  selectedActionIds?: readonly string[] | null,
): AppliedPlan {
  const actions = Array.isArray(plan?.actions) ? plan.actions : [];
  const selected = selectedActionIds ? new Set(selectedActionIds) : null;
  const applied: string[] = [];
  const skipped: AppliedPlan['skipped'] = [];
  const known = new Set(actions.map((a) => a.id));
  if (selected) {
    for (const id of selected) if (!known.has(id)) skipped.push({ actionId: id, reason: 'Unknown action id.' });
  }
  for (const action of actions) {
    if (selected && !selected.has(action.id)) continue;
    const missing = action.dependsOn.find((dep) => !applied.includes(dep));
    if (missing) {
      skipped.push({ actionId: action.id, reason: `Requires "${missing}", which was not applied.` });
      continue;
    }
    const problem = applyAction(copy, action);
    if (problem) skipped.push({ actionId: action.id, reason: problem });
    else applied.push(action.id);
  }
  return { graph: copy, applied, skipped };
}

// ---------------------------------------------------------------------------
// Candidate scoring
// ---------------------------------------------------------------------------

interface Context {
  index: GraphIndex;
  state: ShockState;
  params: EngineParams;
}

interface Affinity {
  docContribution: number;
  epicExperience: number;
  domainExperience: number;
  sameTeam: number;
  /** The doc behind `docContribution`, for the rationale. */
  docId: NodeId | null;
  docSole: boolean;
  epicId: NodeId | null;
  teamId: NodeId | null;
}

/** Signals that do not depend on headroom, for every available person, for one target node. */
function affinities(ctx: Context, targetId: NodeId): Map<NodeId, Affinity> {
  const { index, state, params } = ctx;
  const target = index.nodes.get(targetId)!;
  const out = new Map<NodeId, Affinity>();

  // Docs linked to the target, and each person's share of what is still known about them.
  const docIds = new Set<NodeId>();
  const epicIds = new Set<NodeId>();
  let projectKey: string | null = null;
  let component: string | null = null;
  if (target.kind === 'doc') {
    docIds.add(targetId);
    for (const ref of index.worksOfDoc.get(targetId) ?? []) {
      const epic = epicOf(index, ref.other);
      if (epic) epicIds.add(epic);
      const work = index.nodes.get(ref.other) as WorkNode;
      projectKey ??= work.projectKey ?? null;
    }
  } else if (target.kind === 'epic' || target.kind === 'issue') {
    const epic = epicOf(index, targetId);
    if (epic) epicIds.add(epic);
    for (const ref of index.docsOfWork.get(targetId) ?? []) docIds.add(ref.other);
    if (epic && epic !== targetId) for (const ref of index.docsOfWork.get(epic) ?? []) docIds.add(ref.other);
    if (target.kind === 'epic') {
      for (const child of index.childrenOfEpic.get(targetId) ?? []) {
        for (const ref of index.docsOfWork.get(child.other) ?? []) docIds.add(ref.other);
      }
    }
    projectKey = target.projectKey ?? null;
    component = target.component ?? null;
  }

  // `busFactorOf` reports shares against everything that was known BEFORE the shocks: when the main
  // author leaves, the co-author who wrote 13% of a page still only knows 13% of it.
  const docShare = new Map<NodeId, { share: number; docId: NodeId; sole: boolean }>();
  for (const docId of [...docIds].sort(compareIds)) {
    let holders = busFactorOf(index, state, params, docId)?.holders ?? [];
    if (holders.length === 0) {
      // Nobody has recent activity on it: fall back to anybody who ever touched it.
      const points = new Map<NodeId, number>();
      let total = 0;
      for (const ref of index.contributionsTo.get(docId) ?? []) {
        const w = typeof ref.edge.weight === 'number' && ref.edge.weight >= 0 ? ref.edge.weight : 1;
        points.set(ref.other, (points.get(ref.other) ?? 0) + w);
        total += w;
      }
      holders = [...points.entries()].map(([personId, p]) => ({ personId, points: p, share: total > 0 ? p / total : 0 }));
    }
    const remaining = holders.filter((h) => isAvailable(index, state, h.personId));
    for (const holder of remaining) {
      const current = docShare.get(holder.personId);
      if (!current || holder.share > current.share) {
        docShare.set(holder.personId, { share: holder.share, docId, sole: remaining.length === 1 });
      }
    }
  }

  const epicShare = new Map<NodeId, { share: number; epicId: NodeId }>();
  for (const epicId of [...epicIds].sort(compareIds)) {
    for (const holder of busFactorOf(index, state, params, epicId)?.holders ?? []) {
      if (!isAvailable(index, state, holder.personId)) continue;
      const current = epicShare.get(holder.personId);
      if (!current || holder.share > current.share) epicShare.set(holder.personId, { share: holder.share, epicId });
    }
  }

  // Team that owns the target: its own team, its epic's, else the team of whoever had it.
  let teamId: NodeId | null = index.teamOfNode.get(targetId)?.other ?? null;
  if (!teamId) for (const epicId of epicIds) teamId ??= index.teamOfNode.get(epicId)?.other ?? null;
  const previous = index.assignee.get(targetId)?.other ?? index.owner.get(targetId)?.other ?? null;
  const previousTeams = previous ? (index.teamsOfPerson.get(previous) ?? []).map((r) => r.other) : [];

  for (const person of index.persons) {
    if (!isAvailable(index, state, person.id)) continue;
    let domain = 0;
    if (projectKey || component) {
      let sameProject = false;
      let sameComponent = false;
      const touched = [
        ...(index.assignedWork.get(person.id) ?? []),
        ...(index.contributionsBy.get(person.id) ?? []).map((r) => r.other),
        ...(index.ownedNodes.get(person.id) ?? []).map((r) => r.other),
      ];
      for (const id of touched) {
        if (id === targetId) continue;
        const node = index.nodes.get(id);
        if (!node || (node.kind !== 'epic' && node.kind !== 'issue')) continue;
        if (projectKey && node.projectKey === projectKey) sameProject = true;
        if (component && node.component === component) sameComponent = true;
      }
      domain = (sameProject ? 0.5 : 0) + (sameComponent ? 0.5 : 0);
    }
    const teams = (index.teamsOfPerson.get(person.id) ?? []).map((r) => r.other);
    const onTeam = teamId ? teams.includes(teamId) : teams.some((t) => previousTeams.includes(t));
    const doc = docShare.get(person.id);
    const epic = epicShare.get(person.id);
    out.set(person.id, {
      docContribution: doc?.share ?? 0,
      epicExperience: epic?.share ?? 0,
      domainExperience: domain,
      sameTeam: onTeam ? 1 : 0,
      docId: doc?.docId ?? null,
      docSole: doc?.sole ?? false,
      epicId: epic?.epicId ?? null,
      teamId: onTeam ? (teamId ?? teams.find((t) => previousTeams.includes(t)) ?? null) : null,
    });
  }
  return out;
}

function familiarityOf(a: Affinity): number {
  return (
    (a.docContribution * CANDIDATE_WEIGHTS.docContribution +
      a.epicExperience * CANDIDATE_WEIGHTS.epicExperience +
      a.domainExperience * CANDIDATE_WEIGHTS.domainExperience +
      a.sameTeam * CANDIDATE_WEIGHTS.sameTeam) /
    FAMILIARITY_WEIGHT
  );
}

function rampUpOf(a: Affinity, params: EngineParams): number {
  const cold = Math.max(params.coldRampUpFactor, params.minRampUpFactor);
  return round(params.minRampUpFactor + (cold - params.minRampUpFactor) * (1 - familiarityOf(a)), 2);
}

function listPhrases(parts: string[]): string {
  if (parts.length <= 1) return parts.join('');
  return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

function fmt(n: number): string {
  return String(round(n, 1));
}

/** Full candidate record for one person, given the effort the item needs and their current headroom. */
function scoreCandidate(
  ctx: Context,
  personId: NodeId,
  a: Affinity,
  rawEffort: number,
  headroomEffortDays: number,
  withRampUp: boolean,
): CandidateScore {
  const { index, params } = ctx;
  const rampUpFactor = withRampUp ? rampUpOf(a, params) : 1;
  const need = rawEffort * rampUpFactor;
  const headroom = need > 0 ? Math.min(1, Math.max(0, headroomEffortDays) / need) : 1;
  const fits = headroomEffortDays + 1e-9 >= need;
  const score =
    100 *
    (a.docContribution * CANDIDATE_WEIGHTS.docContribution +
      a.epicExperience * CANDIDATE_WEIGHTS.epicExperience +
      a.domainExperience * CANDIDATE_WEIGHTS.domainExperience +
      a.sameTeam * CANDIDATE_WEIGHTS.sameTeam +
      headroom * CANDIDATE_WEIGHTS.headroom);
  const name = index.nodes.get(personId)!.label;
  const phrases: string[] = [];
  if (a.docContribution > 0 && a.docId) {
    const doc = describeNode(index.nodes.get(a.docId));
    const share = Math.round(a.docContribution * 100);
    phrases.push(
      a.docSole && share < 100
        ? `is the only remaining contributor to ${doc} (${share}% of its content)`
        : `contributed ${share}% of ${doc}`,
    );
  }
  if (a.epicExperience > 0 && a.epicId) {
    phrases.push(`already carries ${Math.round(a.epicExperience * 100)}% of ${describeNode(index.nodes.get(a.epicId))}`);
  }
  if (a.domainExperience >= 1) phrases.push('has worked in the same project and component');
  else if (a.domainExperience > 0) phrases.push('has worked in the same project');
  if (a.sameTeam > 0 && a.teamId) phrases.push(`is on the ${index.nodes.get(a.teamId)!.label} team`);
  const capacity = fits
    ? `has ${fmt(headroomEffortDays)} days of headroom for the ${fmt(need)} days this needs`
    : `has only ${fmt(Math.max(0, headroomEffortDays))} days of headroom for the ${fmt(need)} days this needs`;
  const rationale =
    phrases.length > 0
      ? `${name} ${listPhrases([...phrases, capacity])}.`
      : `${name} has no prior context on this work but ${capacity}.`;
  return {
    personId,
    score: round(score, 1),
    breakdown: {
      docContribution: round(a.docContribution, 4),
      epicExperience: round(a.epicExperience, 4),
      domainExperience: round(a.domainExperience, 4),
      sameTeam: a.sameTeam,
      headroom: round(headroom, 4),
    },
    familiarity: round(familiarityOf(a), 4),
    rampUpFactor,
    fits,
    headroomEffortDays: round(Math.max(0, headroomEffortDays), 2),
    rationale,
  };
}

function byScore(a: CandidateScore, b: CandidateScore): number {
  return b.score - a.score || compareIds(a.personId, b.personId);
}

function isFamiliar(c: CandidateScore): boolean {
  return c.familiarity + 1e-9 >= FAMILIAR_THRESHOLD;
}

// ---------------------------------------------------------------------------
// Plan search
// ---------------------------------------------------------------------------

interface Draft {
  actions: PlanAction[];
}

function objectiveOf(scenario: LightScenario, commitments: Commitments): number {
  const { light, plan, run, index } = scenario;
  let late = 0;
  let finishSum = 0;
  for (const id of light.deliverables) {
    const i = plan.pos.get(id);
    if (i === undefined) continue;
    const f = run.finish[i]!;
    finishSum += f;
    const weight = PRIORITY_WEIGHT[priorityOf(index.nodes.get(id)!)] / 2;
    late += weight * Math.max(0, f - (commitments[id] ?? f));
  }
  const overloaded = light.workloads.filter((w) => w.available && w.utilization > 1.0001).length;
  const mean = light.deliverables.length > 0 ? finishSum / light.deliverables.length : 0;
  return late + 5 * light.orphanedItems + 3 * overloaded + 2 * light.orphanedDocs + 2 * light.spofCount + 0.05 * mean;
}

/** Fractional business days each deliverable is past its commitment. */
function latenessOf(scenario: LightScenario, commitments: Commitments): Map<NodeId, number> {
  const out = new Map<NodeId, number>();
  for (const id of scenario.light.deliverables) {
    const i = scenario.plan.pos.get(id);
    if (i !== undefined) out.set(id, Math.max(0, scenario.run.finish[i]! - (commitments[id] ?? Infinity)));
  }
  return out;
}

function shockSummary(index: GraphIndex, shocks: readonly Shock[]): string {
  const parts = shocks.map((shock) => {
    if (shock.type === 'remove_person') {
      const name = index.nodes.get(shock.personId)?.label ?? shock.personId;
      return shock.outOfOfficeDays ? `${name} out of office for ${shock.outOfOfficeDays} business days` : `${name} leaves`;
    }
    if (shock.type === 'slip') return `${describeNode(index.nodes.get(shock.nodeId))} slips ${shock.businessDays} business days`;
    return `${index.nodes.get(shock.teamId)?.label ?? shock.teamId} capacity cut ${shock.percent}%`;
  });
  return parts.length > 0 ? parts.join('; ') : 'no shocks';
}

/**
 * Propose a rescue plan for the shocked org described by `simulation` (the
 * result of `simulate(graph, shocks)` on the same graph). Pure: the graph and
 * the simulation result are not modified.
 */
export function proposeRebalance(
  graph: OrgGraph,
  simulation: SimulationResult,
  options?: RebalanceOptions | null,
): RescuePlan {
  const opts = resolveOptions(options);
  const params = simulation.params;
  const commitments = simulation.commitments;
  const shocks = simulation.shocks;
  const baseIndex = buildIndex(graph);
  const baseState = applyShocks(baseIndex, shocks).state;
  const shocked = computeScenario(baseIndex, baseState, params, commitments);
  const ctx: Context = { index: baseIndex, state: baseState, params };
  const scenarioText = shockSummary(baseIndex, shocks);

  let evaluations = 0;
  const evaluate = (draft: Draft): { scenario: LightScenario; objective: number; worstLate: number } => {
    evaluations++;
    const applied = applyPlanTo(shallowCloneGraph(graph), draft);
    const index = buildIndex(applied.graph);
    const scenario = computeLightScenario(index, applyShocks(index, shocks).state, params);
    let worstLate = 0;
    for (const late of latenessOf(scenario, commitments).values()) worstLate = Math.max(worstLate, late);
    return { scenario, objective: objectiveOf(scenario, commitments), worstLate };
  };

  const personName = (id: NodeId | null): string => (id ? (baseIndex.nodes.get(id)?.label ?? id) : 'nobody');
  const isCandidate = (personId: NodeId): boolean =>
    isAvailable(baseIndex, baseState, personId) && !((baseState.outOfOffice.get(personId) ?? 0) > 0);

  const affinityCache = new Map<NodeId, Map<NodeId, Affinity>>();
  const affinityFor = (targetId: NodeId): Map<NodeId, Affinity> => {
    let cached = affinityCache.get(targetId);
    if (!cached) {
      cached = affinities(ctx, targetId);
      affinityCache.set(targetId, cached);
    }
    return cached;
  };
  const candidatesFor = (itemId: NodeId, rawEffort: number, headroom: Map<NodeId, number>, exclude: NodeId | null): CandidateScore[] => {
    const list: CandidateScore[] = [];
    for (const [personId, a] of affinityFor(itemId)) {
      if (personId === exclude || !isCandidate(personId)) continue;
      list.push(scoreCandidate(ctx, personId, a, rawEffort, headroom.get(personId) ?? 0, true));
    }
    return list.sort(byScore);
  };

  const headroom = new Map<NodeId, number>();
  for (const w of shocked.evaluation.snapshot.workloads) headroom.set(w.personId, w.available ? w.headroomEffortDays : 0);

  const effortById = (id: NodeId): number => effortOf(baseIndex.nodes.get(id) as WorkNode, params);
  const itemRank = (id: NodeId): number => PRIORITY_WEIGHT[priorityOf(baseIndex.nodes.get(id)!)];

  // ---- action builders ------------------------------------------------------
  const reassignAction = (
    itemId: NodeId,
    chosen: CandidateScore,
    all: CandidateScore[],
    reason: RebalanceReason,
    overloads: boolean,
  ): ReassignIssueAction => {
    const node = baseIndex.nodes.get(itemId) as WorkNode;
    const from = baseIndex.assignee.get(itemId)?.other ?? null;
    const before = effortById(itemId);
    const after = round(before * chosen.rampUpFactor, 2);
    const to = personName(chosen.personId);
    const why =
      reason === 'orphaned'
        ? from
          ? `${personName(from)} is no longer available`
          : 'it had no assignee'
        : reason === 'stalled'
          ? `${personName(from)} is out of office`
          : `it is on the critical path of a late deliverable`;
    return {
      id: `reassign:${itemId}`,
      type: 'reassign_issue',
      dependsOn: [],
      summary: `Reassign ${describeNode(node)} from ${personName(from)} to ${to}.`,
      issueId: itemId,
      issueKey: node.key ?? null,
      role: 'assignee',
      fromPersonId: from,
      toPersonId: chosen.personId,
      reason,
      rampUpFactor: chosen.rampUpFactor,
      effortDaysBefore: before,
      effortDaysAfter: after,
      overloadsAssignee: overloads,
      candidate: chosen,
      alternatives: all.filter((c) => c.personId !== chosen.personId).slice(0, opts.maxAlternatives),
      comment: [
        `BlastRadius rebalance: reassigned from ${personName(from)} to ${to} because ${why}.`,
        `Why ${to}: ${chosen.rationale}`,
        `Ramp-up: x${chosen.rampUpFactor} (remaining effort ${fmt(before)}d -> ${fmt(after)}d).`,
        overloads ? `Warning: nobody had enough headroom; this pushes ${to} past capacity.` : '',
        `Scenario: ${scenarioText}.`,
      ]
        .filter((line) => line.length > 0)
        .join('\n'),
    };
  };

  const handoverAction = (parent: ReassignIssueAction | SplitTaskAction, toPersonId: NodeId, rawEffort: number, rampUp: number): CreateHandoverTaskAction => {
    const node = baseIndex.nodes.get(parent.issueId) as WorkNode;
    const from = parent.fromPersonId;
    const epicId = epicOf(baseIndex, parent.issueId);
    const docIds = new Set<NodeId>();
    for (const ref of baseIndex.docsOfWork.get(parent.issueId) ?? []) docIds.add(ref.other);
    if (epicId) for (const ref of baseIndex.docsOfWork.get(epicId) ?? []) docIds.add(ref.other);
    const docLines = [...docIds].sort(compareIds).map((docId) => {
      const holders = (busFactorOf(baseIndex, baseState, params, docId)?.holders ?? [])
        .filter((h) => h.personId !== toPersonId)
        .slice(0, 2)
        .map((h) => personName(h.personId));
      const ask = holders.length > 0 ? `ask ${listPhrases(holders)}` : 'nobody else is left who knows it, so record what you learn';
      return `- Read ${describeNode(baseIndex.nodes.get(docId))}; ${ask}.`;
    });
    const fromAvailable = from !== null && isAvailable(baseIndex, baseState, from);
    const estimate = Math.max(0.5, round((rampUp - 1) * rawEffort, 1));
    const suffix = parent.type === 'split_task' ? `:${toPersonId}` : '';
    return {
      id: `handover:${parent.issueId}${suffix}`,
      type: 'create_handover_task',
      dependsOn: [parent.id],
      summary: `Create a handover task for ${personName(toPersonId)} on ${describeNode(node)}.`,
      title: `Handover: ${node.label} (${personName(from)} to ${personName(toPersonId)})`,
      description: [
        `${personName(toPersonId)} is taking over ${describeNode(node)}${from ? ` from ${personName(from)}` : ''}.`,
        fromAvailable
          ? `- Book a handover session with ${personName(from)}.`
          : from
            ? `- ${personName(from)} is not available for a handover; rebuild the context from the sources below.`
            : '- This item had no owner; confirm scope with the epic owner first.',
        ...docLines,
        `- Confirm the remaining scope and due date, then update the estimate on the linked issue.`,
        `Estimated ramp-up: ${fmt(estimate)} day(s). Created by BlastRadius (${scenarioText}).`,
      ].join('\n'),
      linkedIssueId: parent.issueId,
      linkedIssueKey: node.key ?? null,
      assigneeId: toPersonId,
      estimateDays: estimate,
      labels: ['blastradius-handover'],
    };
  };

  const splitAction = (
    itemId: NodeId,
    reason: RebalanceReason,
    parts: Array<{ personId: NodeId; effortDays: number; rampUpFactor: number; candidate: CandidateScore | null }>,
  ): SplitTaskAction => {
    const node = baseIndex.nodes.get(itemId) as WorkNode;
    const from = baseIndex.assignee.get(itemId)?.other ?? null;
    const built: SplitPart[] = parts.map((part, position) => ({
      personId: part.personId,
      effortDays: round(part.effortDays, 2),
      rampUpFactor: part.rampUpFactor,
      nodeId: position === 0 ? itemId : `${itemId}~part${position + 1}`,
      title: `${node.label} (part ${position + 1} of ${parts.length})`,
      candidate: part.candidate,
    }));
    const who = listPhrases(built.map((p) => `${personName(p.personId)} (${fmt(p.effortDays)}d)`));
    return {
      id: `split:${itemId}`,
      type: 'split_task',
      dependsOn: [],
      summary: `Split ${describeNode(node)} between ${who}.`,
      issueId: itemId,
      issueKey: node.key ?? null,
      fromPersonId: from,
      reason,
      parts: built,
      comment: [
        `BlastRadius rebalance: split between ${who} so the parts can run in parallel.`,
        ...built.filter((p) => p.candidate).map((p) => `Why ${personName(p.personId)}: ${p.candidate!.rationale}`),
        `Scenario: ${scenarioText}.`,
      ].join('\n'),
    };
  };

  const withHandovers = (actions: PlanAction[]): PlanAction[] => {
    const out: PlanAction[] = [];
    for (const action of actions) {
      out.push(action);
      if (action.type === 'reassign_issue' && action.role === 'assignee') {
        out.push(handoverAction(action, action.toPersonId, action.effortDaysBefore, action.rampUpFactor));
      } else if (action.type === 'split_task') {
        for (const part of action.parts) {
          if (part.personId !== action.fromPersonId) out.push(handoverAction(action, part.personId, part.effortDays, part.rampUpFactor));
        }
      }
    }
    return out;
  };

  const actions: PlanAction[] = [];
  const unresolved: UnresolvedItem[] = [];
  const notes: string[] = [];
  const touched = new Set<NodeId>();

  // ---- 1. orphaned work: global greedy over pairs that fit ------------------------
  const orphanIds = [...shocked.evaluation.orphaned].sort(compareIds);
  const remaining = new Set(orphanIds);
  const pairBudget = 60000;
  const globalGreedy = orphanIds.length * orphanIds.length * Math.max(1, baseIndex.persons.length) <= pairBudget;
  const order = [...orphanIds].sort((a, b) => itemRank(b) - itemRank(a) || effortById(b) - effortById(a) || compareIds(a, b));
  const book = (itemId: NodeId, chosen: CandidateScore, all: CandidateScore[], overloads: boolean): void => {
    actions.push(reassignAction(itemId, chosen, all, 'orphaned', overloads));
    headroom.set(chosen.personId, (headroom.get(chosen.personId) ?? 0) - effortById(itemId) * chosen.rampUpFactor);
    remaining.delete(itemId);
    touched.add(itemId);
  };
  if (globalGreedy) {
    while (remaining.size > 0) {
      let best: { itemId: NodeId; chosen: CandidateScore; all: CandidateScore[] } | null = null;
      for (const itemId of order) {
        if (!remaining.has(itemId)) continue;
        const all = candidatesFor(itemId, effortById(itemId), headroom, null);
        const chosen = all.find((c) => c.fits && isFamiliar(c));
        if (chosen && (!best || chosen.score > best.chosen.score)) best = { itemId, chosen, all };
      }
      if (!best) break;
      book(best.itemId, best.chosen, best.all, false);
    }
  } else {
    for (const itemId of order) {
      const all = candidatesFor(itemId, effortById(itemId), headroom, null);
      const chosen = all.find((c) => c.fits && isFamiliar(c));
      if (chosen) book(itemId, chosen, all, false);
    }
  }

  // ---- 2. what fits no familiar person: split, else cold start, else overload and say so ----
  for (const itemId of order) {
    if (!remaining.has(itemId)) continue;
    const effort = effortById(itemId);
    const all = candidatesFor(itemId, effort, headroom, null);
    if (all.length === 0) {
      unresolved.push({ nodeId: itemId, reason: 'Nobody is available to take this item.' });
      remaining.delete(itemId);
      continue;
    }
    let done = false;
    const min = opts.minSplitEffortDays;
    const familiar = all.filter(isFamiliar);
    const capOf = (c: CandidateScore): number => Math.max(0, headroom.get(c.personId) ?? 0) / c.rampUpFactor;
    for (let a = 0; a < familiar.length && !done && effort >= 2 * min; a++) {
      const first = familiar[a]!;
      const cap1 = capOf(first);
      if (cap1 < min) continue;
      for (let b = a + 1; b < familiar.length; b++) {
        const second = familiar[b]!;
        const cap2 = capOf(second);
        if (cap2 < min || cap1 + cap2 + 1e-9 < effort) continue;
        // Share the work in proportion to free capacity, in half-day steps, each part at least `min`.
        let firstRaw = Math.round(((effort * cap1) / (cap1 + cap2)) * 2) / 2;
        firstRaw = Math.min(firstRaw, Math.floor(cap1 * 2) / 2, effort - min);
        firstRaw = Math.max(firstRaw, min, Math.ceil((effort - cap2) * 2) / 2);
        const restRaw = effort - firstRaw;
        if (restRaw < min || firstRaw > cap1 + 1e-9 || restRaw > cap2 + 1e-9) continue;
        const parts = [
          { personId: first.personId, effortDays: firstRaw, rampUpFactor: first.rampUpFactor, candidate: first },
          { personId: second.personId, effortDays: restRaw, rampUpFactor: second.rampUpFactor, candidate: second },
        ].sort((x, y) => y.effortDays - x.effortDays);
        actions.push(splitAction(itemId, 'orphaned', parts));
        headroom.set(first.personId, (headroom.get(first.personId) ?? 0) - firstRaw * first.rampUpFactor);
        headroom.set(second.personId, (headroom.get(second.personId) ?? 0) - restRaw * second.rampUpFactor);
        done = true;
        break;
      }
    }
    if (!done) {
      const cold = all.find((c) => c.fits);
      if (cold) {
        book(itemId, cold, all, false);
      } else {
        const chosen = all[0]!;
        const short = effort * chosen.rampUpFactor - Math.max(0, headroom.get(chosen.personId) ?? 0);
        book(itemId, chosen, all, true);
        notes.push(
          `Nobody has enough headroom for ${describeNode(baseIndex.nodes.get(itemId))}; it goes to ${personName(chosen.personId)} anyway, ${fmt(short)} effort-days over their capacity for the next ${params.planningHorizonDays} business days.`,
        );
      }
    }
    remaining.delete(itemId);
    touched.add(itemId);
  }

  // ---- 3. repair: let the simulation overrule the ranking where it has to ------------------
  let current = evaluate({ actions });
  for (let pass = 0; pass < 2; pass++) {
    let changed = false;
    for (let k = 0; k < actions.length; k++) {
      const action = actions[k]!;
      if (action.type !== 'reassign_issue' || action.role !== 'assignee') continue;
      if (evaluations >= opts.maxEvaluations) break;
      const effort = action.effortDaysBefore;
      const without = evaluate({ actions: actions.filter((_, i) => i !== k) });
      // Worse than leaving the item unowned (on the objective, or by making the worst deliverable
      // later): a busy person's queue can be slower than a backfill.
      const harms = (r: { objective: number; worstLate: number }): boolean =>
        r.objective > without.objective + 1e-9 || r.worstLate > without.worstLate + 1e-9;
      const harmful = harms(current);
      // Headroom as if this item were not booked yet.
      const free = new Map(headroom);
      free.set(action.toPersonId, (free.get(action.toPersonId) ?? 0) + effort * action.rampUpFactor);
      const all = candidatesFor(action.issueId, effort, free, null);
      const others = all.filter((c) => c.fits && c.personId !== action.toPersonId);
      const pool = harmful
        ? others.slice(0, 4)
        : action.overloadsAssignee
          ? []
          : others.filter((c) => isFamiliar(c) && c.score + NEAR_TIE_POINTS >= action.candidate.score).slice(0, 3);
      let bestSwap: { action: ReassignIssueAction; result: ReturnType<typeof evaluate> } | null = null;
      for (const alt of pool) {
        if (evaluations >= opts.maxEvaluations) break;
        const swapped = reassignAction(action.issueId, alt, all, action.reason, false);
        const result = evaluate({ actions: actions.map((a, i) => (i === k ? swapped : a)) });
        if (harmful) {
          // Take the best-ranked person who does no harm.
          if (!harms(result)) {
            bestSwap = { action: swapped, result };
            break;
          }
        } else if (result.objective < current.objective - 0.5 && !harms(result) && (!bestSwap || result.objective < bestSwap.result.objective)) {
          bestSwap = { action: swapped, result };
        }
      }
      let kept: ReassignIssueAction = action;
      if (bestSwap) {
        headroom.set(action.toPersonId, (headroom.get(action.toPersonId) ?? 0) + effort * action.rampUpFactor);
        headroom.set(bestSwap.action.toPersonId, (headroom.get(bestSwap.action.toPersonId) ?? 0) - effort * bestSwap.action.rampUpFactor);
        actions[k] = bestSwap.action;
        kept = bestSwap.action;
        current = bestSwap.result;
        changed = true;
      }
      if (harmful && harms(current)) {
        // Nobody who fits does better than not assigning it: say so instead of forcing it.
        headroom.set(kept.toPersonId, (headroom.get(kept.toPersonId) ?? 0) + effort * kept.rampUpFactor);
        actions.splice(k, 1);
        k--;
        current = without;
        changed = true;
        unresolved.push({
          nodeId: kept.issueId,
          reason: `Left without an owner: giving it to ${personName(kept.toPersonId)}, the best candidate with room, would finish later than the ${params.orphanPickupDelayDays}-business-day backfill the model assumes. It needs a new owner from outside the current plan.`,
        });
      }
    }
    if (!changed) break;
  }

  // ---- 4. crash the critical path of late deliverables ------------------------------
  if (opts.crashCriticalPath) {
    for (let move = 0; move < opts.maxCrashMoves && evaluations < opts.maxEvaluations; move++) {
      const { scenario } = current;
      const { plan, run, light, index } = scenario;
      const lateNow = latenessOf(scenario, commitments);
      const critical: NodeId[] = [];
      const seen = new Set<number>();
      for (const id of light.deliverables) {
        if (!((lateNow.get(id) ?? 0) > 1e-9)) continue;
        let i = plan.pos.get(id);
        while (i !== undefined && i >= 0 && !seen.has(i)) {
          seen.add(i);
          if (plan.kind[i] === KIND_LEAF && plan.open[i] === 1) critical.push(plan.ids[i]!);
          i = run.binding[i]!;
        }
      }
      if (critical.length === 0) break;
      const free = new Map<NodeId, number>();
      for (const w of light.workloads) free.set(w.personId, w.available ? w.headroomEffortDays : 0);

      type Trial = { action: PlanAction; replaceAt: number; result: ReturnType<typeof evaluate> };
      const search = (familiarOnly: boolean): Trial | null => {
        let best: Trial | null = null;
        const consider = (action: PlanAction, replaceAt = -1): void => {
          if (evaluations >= opts.maxEvaluations) return;
          const trial = replaceAt >= 0 ? actions.map((a, k) => (k === replaceAt ? action : a)) : [...actions, action];
          const result = evaluate({ actions: trial });
          if (!(result.objective < current.objective - 1e-9)) return;
          const lateThen = latenessOf(result.scenario, commitments);
          let gain = 0;
          let rescued = false;
          for (const [id, late] of lateNow) {
            const then = lateThen.get(id) ?? 0;
            gain = Math.max(gain, late - then);
            if (late > 1e-9 && then <= 1e-9) rescued = true; // brings a late deliverable back on time
          }
          if ((rescued || gain + 1e-9 >= opts.minGainDays) && (!best || result.objective < best.result.objective)) {
            best = { action, replaceAt, result };
          }
        };
        const eligible = (c: CandidateScore): boolean => c.fits && isFamiliar(c) === familiarOnly;
        for (const itemId of critical) {
          if (!baseIndex.leafIds.has(itemId)) continue;
          if (touched.has(itemId)) {
            // Already reassigned by this plan: the only further move is to give the new owner a helper.
            const at = actions.findIndex((a) => a.type === 'reassign_issue' && a.role === 'assignee' && a.issueId === itemId);
            const booked = at >= 0 ? (actions[at] as ReassignIssueAction) : null;
            const half = effortById(itemId) / 2;
            if (!booked || booked.overloadsAssignee || half < opts.minSplitEffortDays) continue;
            const helper = candidatesFor(itemId, half, free, booked.toPersonId).find(eligible);
            if (helper) {
              consider(
                splitAction(itemId, booked.reason, [
                  { personId: booked.toPersonId, effortDays: half, rampUpFactor: booked.rampUpFactor, candidate: booked.candidate },
                  { personId: helper.personId, effortDays: half, rampUpFactor: helper.rampUpFactor, candidate: helper },
                ]),
                at,
              );
            }
            continue;
          }
          const i = plan.pos.get(itemId)!;
          if (plan.mode[i] !== MODE_ASSIGNED) continue;
          const owner = index.assignee.get(itemId)?.other ?? null;
          const effort = effortById(itemId);
          const reason: RebalanceReason = shocked.evaluation.stalled.has(itemId) ? 'stalled' : 'critical_path';
          const all = candidatesFor(itemId, effort, free, owner);
          for (const candidate of all.filter(eligible).slice(0, 3)) {
            consider(reassignAction(itemId, candidate, all, reason, false));
          }
          const half = effort / 2;
          if (owner && half >= opts.minSplitEffortDays) {
            const helper = candidatesFor(itemId, half, free, owner).find(eligible);
            if (helper) {
              consider(
                splitAction(itemId, reason, [
                  { personId: owner, effortDays: half, rampUpFactor: 1, candidate: null },
                  { personId: helper.personId, effortDays: half, rampUpFactor: helper.rampUpFactor, candidate: helper },
                ]),
              );
            }
          }
        }
        return best;
      };
      // People with context first; a cold start only when no familiar move wins a day.
      const chosen = search(true) ?? search(false);
      if (!chosen) break;
      if (chosen.replaceAt >= 0) actions[chosen.replaceAt] = chosen.action;
      else actions.push(chosen.action);
      if (chosen.action.type === 'reassign_issue' || chosen.action.type === 'split_task') touched.add(chosen.action.issueId);
      current = chosen.result;
    }
  }

  // ---- 5. ownerless epics and orphaned docs, scored on the graph the plan has produced ----
  const handOver = (targetId: NodeId, need: number, build: (chosen: CandidateScore, all: CandidateScore[]) => PlanAction): void => {
    const { scenario } = current;
    const liveCtx: Context = { index: scenario.index, state: scenario.state, params };
    const free = new Map<NodeId, number>();
    for (const w of scenario.light.workloads) free.set(w.personId, w.available ? w.headroomEffortDays : 0);
    const all: CandidateScore[] = [];
    for (const [personId, a] of affinities(liveCtx, targetId)) {
      if (!isCandidate(personId)) continue;
      all.push(scoreCandidate(liveCtx, personId, a, need, free.get(personId) ?? 0, false));
    }
    all.sort(byScore);
    if (all.length === 0) {
      unresolved.push({ nodeId: targetId, reason: 'Nobody is available to take this over.' });
      return;
    }
    let best: { action: PlanAction; result: ReturnType<typeof evaluate> } | null = null;
    const nearTies = all.filter((c) => c.score + NEAR_TIE_POINTS >= all[0]!.score).slice(0, 3);
    for (const candidate of nearTies) {
      if (best && evaluations >= opts.maxEvaluations) break;
      const action = build(candidate, all);
      const result = evaluate({ actions: [...actions, action] });
      // The best-scoring person keeps the job unless somebody else measurably lowers the objective.
      if (!best || result.objective < best.result.objective - 0.5) best = { action, result };
    }
    if (best) {
      actions.push(best.action);
      current = best.result;
    }
  };

  for (const epic of baseIndex.epics) {
    const owner = baseIndex.owner.get(epic.id)?.other;
    if (!owner || !baseState.removed.has(owner) || baseIndex.leafIds.has(epic.id)) continue;
    if (!shocked.evaluation.busFactor.has(epic.id)) continue; // nothing open left in it
    handOver(epic.id, EPIC_OWNER_EFFORT_DAYS, (chosen, all) => ({
      id: `reassign:${epic.id}`,
      type: 'reassign_issue',
      dependsOn: [],
      summary: `Make ${personName(chosen.personId)} the owner of epic ${describeNode(epic)}.`,
      issueId: epic.id,
      issueKey: epic.key ?? null,
      role: 'owner',
      fromPersonId: owner,
      toPersonId: chosen.personId,
      reason: 'owner_lost',
      rampUpFactor: 1,
      effortDaysBefore: 0,
      effortDaysAfter: 0,
      overloadsAssignee: false,
      candidate: chosen,
      alternatives: all.filter((c) => c.personId !== chosen.personId).slice(0, opts.maxAlternatives),
      comment: [
        `BlastRadius rebalance: ${personName(chosen.personId)} becomes the accountable owner because ${personName(owner)} is no longer available.`,
        `Why ${personName(chosen.personId)}: ${chosen.rationale}`,
        `Scenario: ${scenarioText}.`,
      ].join('\n'),
    }));
  }
  for (const docId of shocked.evaluation.snapshot.orphanedDocIds) {
    const doc = baseIndex.nodes.get(docId)!;
    const from = baseIndex.owner.get(docId)?.other ?? null;
    handOver(docId, DOC_HANDOFF_EFFORT_DAYS, (chosen, all): DocHandoffAction => ({
      id: `doc:${docId}`,
      type: 'doc_handoff',
      dependsOn: [],
      summary: `Hand ${describeNode(doc)} to ${personName(chosen.personId)}.`,
      docId,
      fromPersonId: from,
      toPersonId: chosen.personId,
      candidate: chosen,
      alternatives: all.filter((c) => c.personId !== chosen.personId).slice(0, opts.maxAlternatives),
      note: `${describeNode(doc)} has no active contributor left. ${chosen.rationale} They should review it and confirm it still matches the work it documents.`,
    }));
  }
  for (const goal of baseIndex.goals) {
    const owner = baseIndex.owner.get(goal.id)?.other;
    if (owner && baseState.removed.has(owner)) {
      unresolved.push({ nodeId: goal.id, reason: `Goal owner ${personName(owner)} is gone; choosing a new goal owner is left to a human.` });
    }
  }

  // ---- 6. do no harm: the plan must not score below doing nothing --------------------------
  const measure = (list: PlanAction[]): { applied: AppliedPlan; scenario: ReturnType<typeof computeScenario> } => {
    const applied = applyPlan(graph, { actions: list });
    const index = buildIndex(applied.graph);
    return { applied, scenario: computeScenario(index, applyShocks(index, shocks).state, params, commitments) };
  };
  // Neither headline number may end up worse than in the shocked state.
  const headline = (list: PlanAction[]): { confidence: number; slip: number } => {
    const m = measure(list).scenario.evaluation.snapshot.metrics;
    return { confidence: m.shipConfidence, slip: m.projectedSlipDays };
  };
  const limit = { confidence: simulation.shocked.metrics.shipConfidence, slip: simulation.shocked.metrics.projectedSlipDays };
  const violates = (h: { confidence: number; slip: number }): boolean => h.confidence < limit.confidence || h.slip > limit.slip;
  let now = actions.length > 0 ? headline(actions) : limit;
  while (violates(now)) {
    let best: { at: number; result: { confidence: number; slip: number } } | null = null;
    for (let k = 0; k < actions.length; k++) {
      const action = actions[k]!;
      const movesWork = action.type === 'split_task' || (action.type === 'reassign_issue' && action.role === 'assignee');
      if (!movesWork) continue;
      const trial = headline(actions.filter((_, i) => i !== k));
      if (!best || trial.slip < best.result.slip || (trial.slip === best.result.slip && trial.confidence > best.result.confidence)) {
        best = { at: k, result: trial };
      }
    }
    if (!best) break;
    const dropped = actions.splice(best.at, 1)[0] as ReassignIssueAction | SplitTaskAction;
    now = best.result;
    unresolved.push({
      nodeId: dropped.issueId,
      reason: `Not done: "${dropped.summary}" The people with room would finish it later than the current projection, which would leave the plan worse than doing nothing.`,
    });
  }

  // ---- result: everything below is measured on the healed graph ------------------------
  const finalActions = withHandovers(actions);
  const { applied: healedApplied, scenario: healedScenario } = measure(finalActions);
  const healed = healedScenario.evaluation.snapshot;

  let healedMonteCarlo: HealedMonteCarlo | null = null;
  if (simulation.monteCarlo) {
    const ids = shocked.evaluation.deliverables;
    const sampled = sampleSlips([healedScenario.plan], params, commitments, ids, {
      runs: simulation.monteCarlo.runs,
      seed: simulation.monteCarlo.seed,
    });
    const goalIds = new Set(baseIndex.goals.map((g) => g.id));
    healedMonteCarlo = {
      seed: sampled.seed,
      runs: sampled.runs,
      goals: ids
        .map((id, g) => ({ goalId: id, healed: slipDistribution(sampled.slips[0]![g]!) }))
        .filter((entry) => goalIds.has(entry.goalId)),
      overall: slipDistribution(sampled.worst[0]!),
    };
  }

  const coldStart = (personId: NodeId, candidate: CandidateScore | null, itemId: NodeId): void => {
    if (!candidate || isFamiliar(candidate)) return;
    notes.push(
      `${personName(personId)} takes ${describeNode(baseIndex.nodes.get(itemId))} without prior context (ramp-up x${candidate.rampUpFactor}): nobody familiar with it had the headroom.`,
    );
  };
  for (const action of actions) {
    if (action.type === 'reassign_issue' && action.role === 'assignee') coldStart(action.toPersonId, action.candidate, action.issueId);
    if (action.type === 'split_task') for (const part of action.parts) coldStart(part.personId, part.candidate, action.issueId);
  }

  const baselineMetrics = simulation.baseline.metrics;
  const shockedMetrics = simulation.shocked.metrics;
  for (const w of healed.workloads) {
    const before = simulation.shocked.workloads.find((x) => x.personId === w.personId);
    if (w.available && w.utilization > 1.0001 && before && before.utilization <= 1.0001) {
      const note = `${personName(w.personId)} ends up at ${Math.round(w.utilization * 100)}% of capacity over the next ${params.planningHorizonDays} business days.`;
      if (!notes.includes(note)) notes.push(note);
    }
  }
  if (healed.metrics.projectedSlipDays > 0) {
    const late = healed.metrics.projectedSlipDays;
    notes.push(
      `The plan does not recover everything: the worst deliverable is still projected ${late} business day${late === 1 ? '' : 's'} late (was ${shockedMetrics.projectedSlipDays}).`,
    );
  }
  if (healed.metrics.spofCount > baselineMetrics.spofCount) {
    const n = healed.metrics.spofCount;
    notes.push(
      `${n} ${n === 1 ? 'epic or doc still depends' : 'epics and docs still depend'} on a single person after the plan (${baselineMetrics.spofCount} before the shock); pair a second person on ${n === 1 ? 'it' : 'them'} when capacity allows.`,
    );
  }
  for (const entry of healedApplied.skipped) unresolved.push({ nodeId: entry.actionId, reason: entry.reason });

  const lost = baselineMetrics.shipConfidence - shockedMetrics.shipConfidence;
  return {
    actions: finalActions,
    unresolved,
    notes,
    metrics: { baseline: baselineMetrics, shocked: shockedMetrics, healed: healed.metrics },
    recovery: {
      shipConfidence: {
        baseline: baselineMetrics.shipConfidence,
        shocked: shockedMetrics.shipConfidence,
        healed: healed.metrics.shipConfidence,
      },
      projectedSlipDays: {
        baseline: baselineMetrics.projectedSlipDays,
        shocked: shockedMetrics.projectedSlipDays,
        healed: healed.metrics.projectedSlipDays,
      },
      confidenceRecovered: lost > 0 ? round((healed.metrics.shipConfidence - shockedMetrics.shipConfidence) / lost, 4) : 1,
    },
    healed,
    healedMonteCarlo,
    evaluations,
  };
}

/**
 * Score the plan, or the subset a human selected, by applying it and re-running
 * the simulation. Use this to update the Healed column when actions are ticked
 * on or off.
 */
export function evaluatePlan(
  graph: OrgGraph,
  simulation: SimulationResult,
  plan: Pick<RescuePlan, 'actions'>,
  selectedActionIds?: readonly string[] | null,
): { graph: OrgGraph; healed: StateSnapshot; bar: MetricsBarRow[]; applied: string[]; skipped: AppliedPlan['skipped'] } {
  const applied = applyPlan(graph, plan, selectedActionIds);
  const index = buildIndex(applied.graph);
  const scenario = computeScenario(index, applyShocks(index, simulation.shocks).state, simulation.params, simulation.commitments);
  const healed = scenario.evaluation.snapshot;
  return {
    graph: applied.graph,
    healed,
    bar: metricsBar(simulation.baseline.metrics, simulation.shocked.metrics, healed.metrics),
    applied: applied.applied,
    skipped: applied.skipped,
  };
}
