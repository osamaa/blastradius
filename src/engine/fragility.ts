/**
 * Fragility analysis: bus factor, single points of failure, silent divergence
 * and the Ship Confidence score.
 *
 * BUS FACTOR
 * ----------
 * Each active person collects "knowledge points" on a unit:
 *   doc   : the weight of their recent `contributed_to` edges, plus
 *           `ownerContributionWeight` (3) when they own the page
 *   epic  : 3 when they own it, plus `assigneeContributionWeight` (3) per open
 *           item of the epic assigned to them, plus the weight of their recent
 *           contributions to the epic or any of its issues
 *   goal  : 3 when they own it, plus their points on every open epic supporting it
 * A contribution is recent when its last activity is within
 * `contributorActiveWindowDays` (180) of the reference date, or has no date.
 * People marked inactive in the data hold nothing.
 *
 * The bus factor is the smallest number of people who together hold MORE THAN
 * `busFactorThreshold` (50%) of the unit's points: the number of departures it
 * takes to lose most of the knowledge. 0 means nobody active knows the unit.
 * A person is a single point of failure (SPOF) for every unit whose bus factor
 * is 1 and where they are the top holder.
 *
 * After a shock removes people, the knowledge they held counts as already
 * lost: the bus factor becomes the number of FURTHER departures until more
 * than 50% of the ORIGINAL knowledge is gone (at least 1 while anybody is
 * left, 0 when nobody is). Shares stay relative to the original total, so the
 * co-author who wrote 13% of a page still shows 13% after the main author
 * leaves. Measured this way a removal can never raise a bus factor; measured
 * naively it could (take the dominant author out of 60/20/20 and the remaining
 * 50/50 would look healthier than before).
 *
 * SILENT DIVERGENCE
 * -----------------
 * A doc that documents an epic (or an issue of that epic) is divergent when it
 * was modified after the epic started and neither the doc owner nor the epic
 * owner reviewed it since (`lastOwnerReview` missing or older than
 * `lastModified`). An epic with no start date counts as started only when its
 * status is in_progress, blocked or done.
 *
 * SHIP CONFIDENCE (0-100, per goal)
 * ---------------------------------
 *   score = 100 * ( 0.40 * schedule + 0.25 * flow + 0.15 * resilience
 *                 + 0.10 * docs     + 0.10 * alignment )
 *
 * The scope of a goal is the epics that support it, the open work items in
 * those epics and the docs that document them. Each component is in [0, 1]:
 *
 *   schedule   = clamp((1.5 - r) / (1.5 - 0.8), 0, 1) with r = F / T, where
 *                F = projected finish and T = time to the target, both in
 *                business days from today. F already contains remaining effort,
 *                capacity, queues, dependencies and slips (see schedule.ts).
 *                So: 20% or more buffer scores 1, finishing exactly on the
 *                target scores 0.71, 50% over scores 0. No open work scores 1;
 *                a target that is already past with work remaining scores 0.
 *                A goal without a target date is measured against its baseline
 *                projection plus that same 20% buffer.
 *   flow       = 1 - (open items that are blocked, orphaned or stalled) / (open items)
 *   resilience = 1 - (priority-weighted share of the scope's open epics and docs
 *                     whose bus factor is 1 or 0)
 *   docs       = 1 - (orphaned docs) / (docs)
 *   alignment  = 1 - (silently divergent docs) / (docs)
 *
 * The overall score is the mean of the goal scores weighted by goal priority
 * (low 1, medium 2, high 3, critical 4). With no goals in the graph, the whole
 * graph is scored as one scope and the schedule component is the mean over the
 * epics (or, with no epics, the work items).
 *
 * MONOTONICITY. Every component can only go down when work is blocked,
 * orphaned, slowed or slipped, when a person is removed, when a doc loses its
 * contributors or goes unreviewed. The weights are positive, so the score never
 * rises under any of those changes. The tests assert this on random graphs.
 *
 * The weights are a judgement call, not a fitted model: schedule dominates
 * because a goal is a date, flow comes second because stuck work is the leading
 * indicator of a miss, and the three knowledge terms together are worth 35
 * points because they are risks rather than facts.
 */

import { businessDaysBetween, fromDayNumber, addBusinessDays, toDayNumber, wholeDays } from './dates';
import {
  baseLoadOf,
  buildIndex,
  capacityOf,
  compareIds,
  describeNode,
  isPersonActive,
  PRIORITY_WEIGHT,
  priorityOf,
  resolveParams,
  statusOf,
  type GraphIndex,
} from './graph';
import {
  emptyShockState,
  KIND_EPIC,
  KIND_GOAL,
  KIND_LEAF,
  MODE_ASSIGNED,
  prepareSchedule,
  runSchedule,
  type SchedulePlan,
  type ScheduleRun,
  type ShockState,
} from './schedule';
import type {
  BusFactorEntry,
  Commitments,
  ConfidenceBreakdown,
  ConfidenceComponent,
  Divergence,
  EngineParams,
  FragilityReport,
  GoalOutlook,
  GraphEdge,
  KnowledgeHolder,
  Metrics,
  NodeId,
  NodeSchedule,
  OrgGraph,
  PersonWorkload,
  SimulateOptions,
  Spof,
  StateSnapshot,
} from './types';

export function round(value: number, digits: number): number {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
}

function clamp01(x: number): number {
  return x < 0 ? 0 : x > 1 ? 1 : x;
}

/** Internal result of scoring one state; `snapshot` is the serializable part. */
export interface Evaluation {
  snapshot: StateSnapshot;
  /** Commitment (business-day offset) of every scheduled node. */
  commitments: Commitments;
  blocked: Set<NodeId>;
  orphaned: Set<NodeId>;
  stalled: Set<NodeId>;
  busFactor: Map<NodeId, BusFactorEntry>;
  /** The ids whose lateness drives `projectedSlipDays` and the rebalance objective. */
  deliverables: NodeId[];
}

function contributionIsRecent(edge: GraphEdge, index: GraphIndex, params: EngineParams): boolean {
  const day = toDayNumber(edge.lastActivity);
  return day === null || index.refDay - day <= params.contributorActiveWindowDays;
}

function contributionWeight(edge: GraphEdge): number {
  const w = edge.weight;
  return typeof w === 'number' && Number.isFinite(w) && w >= 0 ? w : 1;
}

/** true when the epic still has open work (or, for a childless epic, is itself open). */
export function isEpicOpen(index: GraphIndex, epicId: NodeId): boolean {
  const children = index.childrenOfEpic.get(epicId);
  if (!children) {
    const epic = index.nodes.get(epicId);
    return !!epic && epic.kind === 'epic' && statusOf(epic) !== 'done';
  }
  return children.some((ref) => {
    const child = index.nodes.get(ref.other);
    return !!child && child.kind === 'issue' && statusOf(child) !== 'done';
  });
}

function addPoints(points: Map<NodeId, number>, personId: NodeId, amount: number): void {
  if (amount > 0) points.set(personId, (points.get(personId) ?? 0) + amount);
}

/** Knowledge points of everybody who is active in the data, whether or not a shock removed them. */
function knowledgePoints(
  index: GraphIndex,
  params: EngineParams,
  unitId: NodeId,
  into: Map<NodeId, number> = new Map(),
): Map<NodeId, number> {
  const node = index.nodes.get(unitId);
  if (!node) return into;
  const counts = (personId: NodeId): boolean => {
    const person = index.nodes.get(personId);
    return !!person && person.kind === 'person' && isPersonActive(person);
  };
  const owner = index.owner.get(unitId)?.other;
  if (owner && counts(owner)) addPoints(into, owner, params.ownerContributionWeight);
  const addContributions = (targetId: NodeId): void => {
    for (const ref of index.contributionsTo.get(targetId) ?? []) {
      if (counts(ref.other) && contributionIsRecent(ref.edge, index, params)) {
        addPoints(into, ref.other, contributionWeight(ref.edge));
      }
    }
  };
  if (node.kind === 'goal') {
    for (const ref of index.epicsOfGoal.get(unitId) ?? []) {
      if (isEpicOpen(index, ref.other)) knowledgePoints(index, params, ref.other, into);
    }
    return into;
  }
  addContributions(unitId);
  if (node.kind === 'epic') {
    const members = index.childrenOfEpic.get(unitId)?.map((ref) => ref.other) ?? [unitId];
    for (const memberId of members) {
      if (memberId !== unitId) addContributions(memberId);
      const member = index.nodes.get(memberId);
      if (!member || (member.kind !== 'issue' && member.kind !== 'epic') || statusOf(member) === 'done') continue;
      const assignee = index.assignee.get(memberId)?.other;
      // The parts of a split task share the weight of the one item they came from.
      const parts = index.partsOfRoot.get(member.derivedFrom ?? memberId) ?? 1;
      if (assignee && counts(assignee)) addPoints(into, assignee, params.assigneeContributionWeight / parts);
    }
  }
  return into;
}

/** Bus factor of one epic, doc or goal in the given state. `holders` are the people still there. */
export function busFactorOf(
  index: GraphIndex,
  state: ShockState,
  params: EngineParams,
  unitId: NodeId,
): BusFactorEntry | null {
  const node = index.nodes.get(unitId);
  if (!node || (node.kind !== 'epic' && node.kind !== 'doc' && node.kind !== 'goal')) return null;
  const points = knowledgePoints(index, params, unitId);
  let total = 0;
  let lost = 0;
  for (const [personId, p] of points) {
    total += p;
    if (state.removed.has(personId)) lost += p;
  }
  const holders: KnowledgeHolder[] = [...points.entries()]
    .filter(([personId]) => !state.removed.has(personId))
    .map(([personId, p]) => ({ personId, points: round(p, 4), share: total > 0 ? round(p / total, 4) : 0 }))
    .sort((a, b) => b.points - a.points || compareIds(a.personId, b.personId));
  let busFactor = 0;
  if (holders.length > 0) {
    const limit = params.busFactorThreshold * total + 1e-9;
    let gone = lost;
    for (const holder of holders) {
      if (gone > limit) break;
      busFactor++;
      gone += holder.points;
    }
    busFactor = Math.max(1, busFactor);
  }
  return { nodeId: unitId, kind: node.kind, busFactor, holders };
}

function findDivergences(index: GraphIndex): Divergence[] {
  const out: Divergence[] = [];
  for (const doc of index.docs) {
    const modified = toDayNumber(doc.lastModified);
    if (modified === null) continue;
    const reviewed = toDayNumber(doc.lastOwnerReview);
    if (reviewed !== null && reviewed >= modified) continue;
    for (const ref of index.worksOfDoc.get(doc.id) ?? []) {
      const work = index.nodes.get(ref.other);
      if (!work || (work.kind !== 'epic' && work.kind !== 'issue')) continue;
      const epicId = work.kind === 'epic' ? work.id : (index.epicOfIssue.get(work.id)?.other ?? null);
      const anchor = epicId ? index.nodes.get(epicId) : work;
      if (!anchor || (anchor.kind !== 'epic' && anchor.kind !== 'issue')) continue;
      const started = toDayNumber(anchor.startDate);
      const status = statusOf(anchor);
      const hasStarted = started !== null ? started <= index.refDay : status !== 'todo';
      if (!hasStarted) continue;
      if (started !== null && modified <= started) continue;
      const since = started !== null ? ` started on ${fromDayNumber(started)}` : ' was already under way';
      const review =
        reviewed === null ? 'has never been reviewed by its owner' : `was last reviewed on ${fromDayNumber(reviewed)}`;
      out.push({
        docId: doc.id,
        workId: work.id,
        epicId,
        modifiedAt: fromDayNumber(modified),
        reviewedAt: reviewed === null ? null : fromDayNumber(reviewed),
        startedAt: started === null ? null : fromDayNumber(started),
        reason: `${describeNode(doc)} changed on ${fromDayNumber(modified)}, after ${describeNode(anchor)}${since}, and ${review}.`,
      });
      break; // one finding per doc is enough
    }
  }
  return out;
}

/** Workload of every person in the given state. */
export function computeWorkloads(
  index: GraphIndex,
  state: ShockState,
  params: EngineParams,
  plan: SchedulePlan,
): PersonWorkload[] {
  const horizon = params.planningHorizonDays;
  const assigned = new Map<NodeId, number>();
  for (let i = 0; i < plan.ids.length; i++) {
    if (plan.kind[i] !== KIND_LEAF || plan.open[i] === 0 || plan.mode[i] !== MODE_ASSIGNED) continue;
    const person = index.assignee.get(plan.ids[i]!)?.other;
    if (person) assigned.set(person, (assigned.get(person) ?? 0) + plan.effort[i]!);
  }
  return index.persons.map((person) => {
    const available = isPersonActive(person) && !state.removed.has(person.id);
    const out = Math.min(horizon, Math.max(0, state.outOfOffice.get(person.id) ?? 0));
    const base = baseLoadOf(person);
    // Capacity cuts and absence shrink the time left for the modelled work; the base load stays.
    const net = Math.max(0, capacityOf(person, params) - base) * (state.capacityFactor.get(person.id) ?? 1) * ((horizon - out) / horizon);
    const capacity = available ? base + net : 0;
    const effort = available ? (assigned.get(person.id) ?? 0) : 0;
    const load = available ? base + (effort * 5) / horizon : 0;
    const headroom = capacity - load;
    return {
      personId: person.id,
      available,
      capacityDaysPerWeek: round(capacity, 2),
      baseLoadDaysPerWeek: round(available ? base : 0, 2),
      assignedEffortDays: round(effort, 2),
      loadDaysPerWeek: round(load, 2),
      headroomDaysPerWeek: round(headroom, 2),
      headroomEffortDays: round(Math.max(0, (headroom * horizon) / 5), 2),
      utilization: round(capacity > 0 ? Math.min(9.99, load / capacity) : load > 0 ? 9.99 : 0, 4),
    };
  });
}

/** Which open work items are blocked, orphaned or stalled, propagated in topological order. */
export function flowSets(index: GraphIndex, plan: SchedulePlan): { blocked: Set<NodeId>; orphaned: Set<NodeId>; stalled: Set<NodeId> } {
  const n = plan.ids.length;
  const stuck = new Uint8Array(n);
  const blocked = new Set<NodeId>();
  const orphaned = new Set<NodeId>();
  const stalled = new Set<NodeId>();
  for (let i = 0; i < n; i++) {
    const deps = plan.deps[i]!;
    if (plan.kind[i] === KIND_GOAL) continue;
    let waits = false;
    for (let k = 0; k < deps.length; k++) {
      if (stuck[deps[k]!]) {
        waits = true;
        break;
      }
    }
    if (plan.kind[i] === KIND_EPIC) {
      stuck[i] = waits ? 1 : 0;
      continue;
    }
    if (plan.open[i] === 0) continue;
    const id = plan.ids[i]!;
    const node = index.nodes.get(id)!;
    const isOrphan = plan.mode[i] !== MODE_ASSIGNED;
    const isStalled = !isOrphan && plan.outOfOffice[i]! > 0;
    if (isOrphan) orphaned.add(id);
    if (isStalled) stalled.add(id);
    const flagged = (node.kind === 'issue' || node.kind === 'epic') && statusOf(node) === 'blocked';
    if (flagged || waits) blocked.add(id);
    stuck[i] = isOrphan || isStalled || plan.slip[i]! > 0 || flagged || waits ? 1 : 0;
  }
  return { blocked, orphaned, stalled };
}

/** The parts of a split task are one piece of work for counting purposes. */
function countItems(index: GraphIndex, ids: Set<NodeId>): number {
  const roots = new Set<NodeId>();
  for (const id of ids) roots.add(index.nodes.get(id)?.derivedFrom ?? id);
  return roots.size;
}

/** The nodes whose lateness is reported as "projected slip": goals, else open epics, else open work items. */
function deliverablesOf(index: GraphIndex, openEpics: { id: NodeId }[]): NodeId[] {
  if (index.goals.length > 0) return index.goals.map((g) => g.id);
  if (openEpics.length > 0) return openEpics.map((e) => e.id);
  return index.leaves.filter((l) => statusOf(l) !== 'done').map((l) => l.id);
}

/** The few numbers the rebalance search needs, without building the full snapshot. */
export interface LightEvaluation {
  orphanedItems: number;
  orphanedDocs: number;
  spofCount: number;
  workloads: PersonWorkload[];
  deliverables: NodeId[];
}

export function evaluateLight(index: GraphIndex, state: ShockState, params: EngineParams, plan: SchedulePlan): LightEvaluation {
  const { orphaned } = flowSets(index, plan);
  const openEpics = index.epics.filter((e) => isEpicOpen(index, e.id));
  let spofCount = 0;
  let orphanedDocs = 0;
  for (const epic of openEpics) if ((busFactorOf(index, state, params, epic.id)?.busFactor ?? 0) <= 1) spofCount++;
  for (const doc of index.docs) {
    const bf = busFactorOf(index, state, params, doc.id)?.busFactor ?? 0;
    if (bf <= 1) spofCount++;
    if (bf === 0) orphanedDocs++;
  }
  return {
    orphanedItems: countItems(index, orphaned),
    orphanedDocs,
    spofCount,
    workloads: computeWorkloads(index, state, params, plan),
    deliverables: deliverablesOf(index, openEpics),
  };
}

function component(value: number, weight: number, detail: string): ConfidenceComponent {
  const v = clamp01(value);
  return { value: round(v, 4), weight: round(weight, 4), points: round(v * weight * 100, 2), detail };
}

function scheduleScore(finish: number, available: number, params: EngineParams): number {
  if (!(finish > 0)) return 1;
  if (!(available > 0)) return 0;
  const ratio = finish / available;
  return clamp01((params.scheduleZeroAt - ratio) / (params.scheduleZeroAt - params.scheduleBufferKnee));
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

/**
 * Score one state of the org. `pinned` carries the commitments of the original
 * baseline; when null, this state defines them (target dates, else its own
 * projection).
 */
export function evaluateState(
  index: GraphIndex,
  state: ShockState,
  params: EngineParams,
  plan: SchedulePlan,
  run: ScheduleRun,
  pinned: Commitments | null,
): Evaluation {
  const n = plan.ids.length;
  const { finish, start } = run;
  const { blocked, orphaned, stalled } = flowSets(index, plan);

  // --- commitments and schedule --------------------------------------------
  const commitments: Commitments = {};
  const schedule: Record<NodeId, NodeSchedule> = {};
  const ownTargetDay = (id: NodeId): number | null => {
    const node = index.nodes.get(id)!;
    const iso = node.kind === 'goal' ? node.targetDate : node.kind === 'epic' || node.kind === 'issue' ? node.dueDate : null;
    const day = toDayNumber(iso);
    return day === null ? null : businessDaysBetween(index.refDay, day);
  };
  for (let i = 0; i < n; i++) {
    const id = plan.ids[i]!;
    const target = ownTargetDay(id);
    const finishDay = wholeDays(finish[i]!);
    const pinnedDay = pinned ? pinned[id] : undefined;
    commitments[id] = typeof pinnedDay === 'number' ? pinnedDay : (target ?? finishDay);
    schedule[id] = {
      startDay: wholeDays(start[i]!),
      finishDay,
      finishDate: fromDayNumber(addBusinessDays(index.refDay, finishDay)),
      lateDays: target === null ? null : Math.max(0, finishDay - target),
    };
  }

  // --- knowledge -------------------------------------------------------------
  const busFactor = new Map<NodeId, BusFactorEntry>();
  const openEpics = index.epics.filter((e) => isEpicOpen(index, e.id));
  for (const unit of [...openEpics, ...index.docs, ...index.goals]) {
    const entry = busFactorOf(index, state, params, unit.id);
    if (entry) busFactor.set(unit.id, entry);
  }
  const orphanedDocIds = index.docs.filter((d) => busFactor.get(d.id)?.busFactor === 0).map((d) => d.id);
  const orphanedDocs = new Set(orphanedDocIds);
  const divergences = findDivergences(index);
  const divergentDocs = new Set(divergences.map((d) => d.docId));

  const spofByPerson = new Map<NodeId, Spof>();
  for (const entry of busFactor.values()) {
    if (entry.busFactor !== 1) continue;
    const top = entry.holders[0]!;
    const unit = index.nodes.get(entry.nodeId)!;
    const sole = entry.holders.length === 1;
    const share = Math.round(top.share * 100);
    const reason =
      entry.kind === 'doc'
        ? sole
          ? `Only active contributor to ${describeNode(unit)}.`
          : `Holds ${share}% of the active knowledge of ${describeNode(unit)}.`
        : entry.kind === 'epic'
          ? sole
            ? `Only active owner or contributor of epic ${describeNode(unit)}.`
            : `Carries ${share}% of epic ${describeNode(unit)}.`
          : `Carries ${share}% of the work behind goal ${describeNode(unit)}.`;
    let spof = spofByPerson.get(top.personId);
    if (!spof) {
      spof = { personId: top.personId, holds: [], criticality: 0 };
      spofByPerson.set(top.personId, spof);
    }
    spof.holds.push({ nodeId: entry.nodeId, kind: entry.kind, share: top.share, sole, reason });
    spof.criticality += PRIORITY_WEIGHT[priorityOf(unit)];
  }
  const spofs = [...spofByPerson.values()].sort(
    (a, b) => b.criticality - a.criticality || compareIds(a.personId, b.personId),
  );
  for (const spof of spofs) spof.holds.sort((a, b) => compareIds(a.nodeId, b.nodeId));

  // --- confidence ------------------------------------------------------------
  const w = params.confidenceWeights;
  const leavesOfEpic = (epicId: NodeId): NodeId[] => index.childrenOfEpic.get(epicId)?.map((r) => r.other) ?? [epicId];
  const scoreScope = (
    epicIds: NodeId[],
    extraLeaves: NodeId[],
    extraDocs: NodeId[],
    scheduleValue: number,
    scheduleDetail: string,
  ): ConfidenceBreakdown => {
    const leafIds = new Set<NodeId>(extraLeaves);
    const docIds = new Set<NodeId>(extraDocs);
    for (const epicId of epicIds) {
      for (const ref of index.docsOfWork.get(epicId) ?? []) docIds.add(ref.other);
      for (const leafId of leavesOfEpic(epicId)) leafIds.add(leafId);
    }
    for (const leafId of leafIds) for (const ref of index.docsOfWork.get(leafId) ?? []) docIds.add(ref.other);
    let open = 0;
    let stuckCount = 0;
    for (const leafId of leafIds) {
      const i = plan.pos.get(leafId);
      if (i === undefined || plan.kind[i] !== KIND_LEAF || plan.open[i] === 0) continue;
      open++;
      if (blocked.has(leafId) || orphaned.has(leafId) || stalled.has(leafId)) stuckCount++;
    }
    let unitWeight = 0;
    let fragileWeight = 0;
    let fragileUnits = 0;
    const unitIds = [...epicIds.filter((e) => isEpicOpen(index, e)), ...docIds];
    for (const unitId of unitIds) {
      const weight = PRIORITY_WEIGHT[priorityOf(index.nodes.get(unitId)!)];
      unitWeight += weight;
      if ((busFactor.get(unitId)?.busFactor ?? 0) <= 1) {
        fragileWeight += weight;
        fragileUnits++;
      }
    }
    let orphanCount = 0;
    let divergentCount = 0;
    for (const docId of docIds) {
      if (orphanedDocs.has(docId)) orphanCount++;
      if (divergentDocs.has(docId)) divergentCount++;
    }
    const docCount = docIds.size;
    const components = {
      schedule: component(scheduleValue, w.schedule, scheduleDetail),
      flow: component(
        open > 0 ? 1 - stuckCount / open : 1,
        w.flow,
        open > 0 ? `${stuckCount} of ${plural(open, 'open item')} blocked, orphaned or stalled.` : 'No open work items.',
      ),
      resilience: component(
        unitWeight > 0 ? 1 - fragileWeight / unitWeight : 1,
        w.resilience,
        unitIds.length > 0
          ? `${fragileUnits} of ${unitIds.length} epics and docs depend on a single person or on nobody.`
          : 'No epics or docs in scope.',
      ),
      docs: component(
        docCount > 0 ? 1 - orphanCount / docCount : 1,
        w.docs,
        docCount > 0 ? `${orphanCount} of ${plural(docCount, 'doc')} have no active contributor.` : 'No docs in scope.',
      ),
      alignment: component(
        docCount > 0 ? 1 - divergentCount / docCount : 1,
        w.alignment,
        docCount > 0 ? `${divergentCount} of ${plural(docCount, 'doc')} changed without an owner review.` : 'No docs in scope.',
      ),
    };
    // Sum the unrounded parts so rounding of the displayed components cannot break monotonicity.
    const raw =
      100 *
      (clamp01(scheduleValue) * w.schedule +
        (open > 0 ? 1 - stuckCount / open : 1) * w.flow +
        (unitWeight > 0 ? 1 - fragileWeight / unitWeight : 1) * w.resilience +
        (docCount > 0 ? 1 - orphanCount / docCount : 1) * w.docs +
        (docCount > 0 ? 1 - divergentCount / docCount : 1) * w.alignment);
    return { score: Math.round(raw + 1e-9), raw: round(raw, 6), components };
  };

  const scheduleFor = (id: NodeId): { value: number; detail: string; slip: number } => {
    const i = plan.pos.get(id)!;
    const f = finish[i]!;
    const commit = commitments[id]!;
    const hasTarget = ownTargetDay(id) !== null;
    const available = hasTarget ? commit : commit / params.scheduleBufferKnee;
    const finishDay = wholeDays(f);
    const slip = Math.max(0, finishDay - commit);
    const what = hasTarget ? 'the target' : 'the original projection';
    const detail = !(f > 0)
      ? 'No open work left.'
      : slip > 0
        ? `Projected ${plural(slip, 'business day')} past ${what}.`
        : `Projected ${plural(commit - finishDay, 'business day')} ahead of ${what}.`;
    return { value: scheduleScore(f, available, params), detail, slip };
  };

  const goals: GoalOutlook[] = index.goals.map((goal) => {
    const i = plan.pos.get(goal.id)!;
    const s = scheduleFor(goal.id);
    const epicIds = (index.epicsOfGoal.get(goal.id) ?? []).map((r) => r.other);
    const target = toDayNumber(goal.targetDate);
    return {
      goalId: goal.id,
      targetDate: target === null ? null : fromDayNumber(target),
      commitmentDay: commitments[goal.id]!,
      projectedFinishDay: wholeDays(finish[i]!),
      projectedFinishDate: schedule[goal.id]!.finishDate,
      slipDays: s.slip,
      confidence: scoreScope(epicIds, [], [], s.value, s.detail),
    };
  });

  const deliverables = deliverablesOf(index, openEpics);

  let shipConfidence: number;
  if (goals.length > 0) {
    let total = 0;
    let weight = 0;
    for (const outlook of goals) {
      const pw = PRIORITY_WEIGHT[priorityOf(index.nodes.get(outlook.goalId)!)];
      total += outlook.confidence.raw * pw;
      weight += pw;
    }
    shipConfidence = Math.round(total / weight + 1e-9);
  } else {
    let sum = 0;
    for (const id of deliverables) sum += scheduleFor(id).value;
    const mean = deliverables.length > 0 ? sum / deliverables.length : 1;
    const whole = scoreScope(
      index.epics.map((e) => e.id),
      index.leaves.map((l) => l.id),
      index.docs.map((d) => d.id),
      mean,
      'Mean schedule health of the work in the graph (no goals defined).',
    );
    shipConfidence = whole.score;
  }

  let projectedSlipDays = 0;
  for (const id of deliverables) {
    const i = plan.pos.get(id)!;
    projectedSlipDays = Math.max(projectedSlipDays, wholeDays(finish[i]!) - commitments[id]!);
  }

  let spofCount = 0;
  for (const unit of [...openEpics, ...index.docs]) {
    if ((busFactor.get(unit.id)?.busFactor ?? 0) <= 1) spofCount++;
  }

  const metrics: Metrics = {
    shipConfidence,
    blockedItems: countItems(index, blocked),
    orphanedItems: countItems(index, orphaned),
    orphanedDocs: orphanedDocIds.length,
    projectedSlipDays,
    spofCount,
    atRiskGoals: goals.filter((g) => g.slipDays > 0).length,
    divergentDocs: divergentDocs.size,
  };

  const sortedIds = (set: Set<NodeId>): NodeId[] => [...set].sort(compareIds);
  const snapshot: StateSnapshot = {
    metrics,
    goals,
    schedule,
    blockedItemIds: sortedIds(blocked),
    orphanedItemIds: sortedIds(orphaned),
    stalledItemIds: sortedIds(stalled),
    orphanedDocIds,
    busFactors: [...busFactor.values()].sort((a, b) => compareIds(a.nodeId, b.nodeId)),
    spofs,
    divergences,
    workloads: computeWorkloads(index, state, params, plan),
  };
  return { snapshot, commitments, blocked, orphaned, stalled, busFactor, deliverables };
}

/**
 * Fragility report for the org as it is today (no shocks): bus factors, SPOFs,
 * silent divergence, workloads and Ship Confidence per goal and overall.
 */
export function analyzeFragility(graph: OrgGraph, options?: Pick<SimulateOptions, 'params'> | null): FragilityReport {
  const params = resolveParams(options?.params);
  const index = buildIndex(graph);
  const state = emptyShockState();
  const plan = prepareSchedule(index, state, params);
  const run = runSchedule(plan, params);
  const { snapshot } = evaluateState(index, state, params, plan, run, null);
  return { ...snapshot, referenceDate: index.referenceDate, warnings: [...index.warnings, ...plan.warnings] };
}
