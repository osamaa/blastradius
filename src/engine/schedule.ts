/**
 * Schedule model: critical-path propagation with a static per-person queue bound.
 *
 * All times are business-day offsets from the reference date (fractional
 * internally, rounded up when reported). The reference day itself is not
 * counted as a working day: 5 days of work from a Wednesday finish the next
 * Wednesday.
 *
 * For every open leaf item i (an issue, or an epic without children) with
 * remaining effort E_i:
 *
 *   velocity(p) = max(minVelocity, (capacity_p - baseLoad_p) * cutFactor_p / 5)   effort-days per business day
 *                 (a 50% capacity cut halves the time available for this work, so it takes twice as long)
 *   ahead_i     = sum of E_j over the items of the same person queued before i
 *                 (queue order: due date, then priority, then id)
 *   ready_i     = outOfOffice_p + ahead_i / velocity(p)
 *   gate_i      = max finish of everything that blocks i, or blocks i's epic
 *                 (at least externalBlockDelayDays when i is flagged blocked
 *                  and no open blocker is known)
 *   start_i     = max(gate_i, ready_i)
 *   finish_i    = start_i + E_i / velocity(p) + slip_i
 *
 * An item with no assignee waits `orphanPickupDelayDays`, then costs
 * `coldRampUpFactor` times its effort at full-time velocity. An item whose
 * assignee was removed by a shock gets the worse of that and what its previous
 * owner would have achieved, so removing somebody can never make a projection
 * better.
 *
 *   epic finish = max finish of its children        goal finish = max finish of its epics
 *
 * A slip of N days on an issue adds N to its finish. A slip on an epic shifts
 * the finish of every open item in it by N, while sequencing inside the epic is
 * unchanged, so everything the epic hands to other work arrives N days late.
 *
 * WHY THIS SHAPE. Start and finish are built only from max() and + over
 * non-negative terms, and the queue order depends on nothing a shock changes.
 * Every shock (and every extra `blocks` edge) can therefore only push finishes
 * later, never earlier. That monotonicity is what makes Ship Confidence
 * monotone, and the tests assert it.
 *
 * WHAT IT IS NOT. It is not a resource-levelling solver. The queue bound
 * assumes people do not idle while blocked (they pull the next item forward),
 * so it can be optimistic when one person holds several items that all wait on
 * late blockers. Public holidays and part-day calendars are not modelled.
 */

import { businessDaysBetween, toDayNumber } from './dates';
import {
  baseLoadOf,
  capacityOf,
  compareIds,
  effortOf,
  isPersonActive,
  priorityWeight,
  statusOf,
  type GraphIndex,
} from './graph';
import type { EngineParams, NodeId, PersonNode } from './types';

/** The combined effect of a list of shocks, in the form the schedule needs. */
export interface ShockState {
  /** People who are gone. */
  removed: Set<NodeId>;
  /** person -> business days out of office. */
  outOfOffice: Map<NodeId, number>;
  /** person -> remaining share of capacity (0.05 - 1). */
  capacityFactor: Map<NodeId, number>;
  /** epic|issue -> business days of slip. */
  slip: Map<NodeId, number>;
}

export function emptyShockState(): ShockState {
  return { removed: new Set(), outOfOffice: new Map(), capacityFactor: new Map(), slip: new Map() };
}

/** Active in the data and not removed by a shock. */
export function isAvailable(index: GraphIndex, state: ShockState, personId: NodeId): boolean {
  const person = index.nodes.get(personId);
  return !!person && person.kind === 'person' && isPersonActive(person) && !state.removed.has(personId);
}

/** Effort-days per business day a person delivers on the modelled work. */
export function velocityOf(person: PersonNode, state: ShockState, params: EngineParams): number {
  const factor = state.capacityFactor.get(person.id) ?? 1;
  const available = (capacityOf(person, params) - baseLoadOf(person)) * factor;
  return Math.max(params.minVelocity, available / 5);
}

export const KIND_LEAF = 0;
export const KIND_EPIC = 1;
export const KIND_GOAL = 2;

export const MODE_ASSIGNED = 0;
/** Assignee removed by a shock: orphaned, but never better off than with the previous owner. */
export const MODE_SHOCK_ORPHAN = 1;
/** No assignee in the data (or an inactive one). */
export const MODE_UNOWNED = 2;

/** Everything about a (graph, shocks) pair that does not change between Monte Carlo runs. */
export interface SchedulePlan {
  /** Scheduled nodes (all work nodes and goals) in topological order. */
  ids: NodeId[];
  pos: Map<NodeId, number>;
  /** Rank of each node among the scheduled ids sorted alphabetically (stable across shock states). */
  rank: Int32Array;
  kind: Uint8Array;
  deps: Int32Array[];
  /** Per dependency: correction added to the dependency's finish (minus the shared epic slip). */
  depLag: Float64Array[];
  effort: Float64Array;
  open: Uint8Array;
  mode: Uint8Array;
  velocity: Float64Array;
  outOfOffice: Float64Array;
  externalDelay: Float64Array;
  slip: Float64Array;
  /** Per person: the positions of their open items, in queue order. */
  queues: Int32Array[];
  warnings: string[];
}

export interface ScheduleRun {
  start: Float64Array;
  finish: Float64Array;
  /** The predecessor that determines this node's timing, or -1 when its own owner does. */
  binding: Int32Array;
}

/** Per-run multipliers for Monte Carlo, indexed by `plan.rank`. */
export interface ScheduleSample {
  effort: Float64Array;
  pickup: Float64Array;
  ramp: Float64Array;
}

export function prepareSchedule(index: GraphIndex, state: ShockState, params: EngineParams): SchedulePlan {
  const warnings: string[] = [];
  const work = [...index.epics, ...index.issues];
  const scheduled: NodeId[] = [...work.map((w) => w.id), ...index.goals.map((g) => g.id)].sort(compareIds);
  const n = scheduled.length;
  const rankOf = new Map<NodeId, number>();
  scheduled.forEach((id, i) => rankOf.set(id, i));

  // Structural dependencies, by alphabetical rank.
  const rawDeps: number[][] = [];
  for (const id of scheduled) {
    const node = index.nodes.get(id)!;
    const out = new Set<number>();
    if (node.kind === 'goal') {
      for (const ref of index.epicsOfGoal.get(id) ?? []) out.add(rankOf.get(ref.other)!);
    } else if (index.leafIds.has(id)) {
      for (const ref of index.blockersOf.get(id) ?? []) out.add(rankOf.get(ref.other)!);
      const epic = index.epicOfIssue.get(id);
      if (epic) for (const ref of index.blockersOf.get(epic.other) ?? []) out.add(rankOf.get(ref.other)!);
    } else {
      for (const ref of index.childrenOfEpic.get(id) ?? []) out.add(rankOf.get(ref.other)!);
    }
    out.delete(rankOf.get(id)!);
    rawDeps.push([...out].sort((a, b) => a - b));
  }

  // Iterative depth-first topological sort. A back edge closes a cycle and is dropped.
  const visit = new Uint8Array(n); // 0 new, 1 on the stack, 2 done
  const order: number[] = [];
  const dropped: Array<Set<number>> = [];
  let droppedCount = 0;
  const stackNode: number[] = [];
  const stackNext: number[] = [];
  for (let root = 0; root < n; root++) {
    if (visit[root] !== 0) continue;
    stackNode.push(root);
    stackNext.push(0);
    visit[root] = 1;
    while (stackNode.length > 0) {
      const top = stackNode.length - 1;
      const node = stackNode[top]!;
      const list = rawDeps[node]!;
      const next = stackNext[top]!;
      if (next < list.length) {
        stackNext[top] = next + 1;
        const dep = list[next]!;
        if (visit[dep] === 0) {
          visit[dep] = 1;
          stackNode.push(dep);
          stackNext.push(0);
        } else if (visit[dep] === 1) {
          (dropped[node] ??= new Set()).add(dep);
          droppedCount++;
          if (droppedCount <= 5) {
            warnings.push(`Dependency cycle: ignoring that ${scheduled[dep]} blocks ${scheduled[node]}.`);
          }
        }
      } else {
        visit[node] = 2;
        order.push(node);
        stackNode.pop();
        stackNext.pop();
      }
    }
  }
  if (droppedCount > 5) warnings.push(`Dependency cycles: ${droppedCount} blocking relations ignored in total.`);

  const ids = order.map((r) => scheduled[r]!);
  const pos = new Map<NodeId, number>();
  ids.forEach((id, i) => pos.set(id, i));
  const posOfRank = new Int32Array(n);
  order.forEach((r, i) => {
    posOfRank[r] = i;
  });

  const plan: SchedulePlan = {
    ids,
    pos,
    rank: Int32Array.from(order),
    kind: new Uint8Array(n),
    deps: new Array<Int32Array>(n),
    depLag: new Array<Float64Array>(n),
    effort: new Float64Array(n),
    open: new Uint8Array(n),
    mode: new Uint8Array(n),
    velocity: new Float64Array(n).fill(1),
    outOfOffice: new Float64Array(n),
    externalDelay: new Float64Array(n),
    slip: new Float64Array(n),
    queues: [],
    warnings,
  };

  const queueByPerson = new Map<NodeId, number[]>();
  for (let i = 0; i < n; i++) {
    const id = ids[i]!;
    const r = order[i]!;
    const node = index.nodes.get(id)!;
    const depRanks = rawDeps[r]!.filter((d) => !dropped[r]?.has(d));
    plan.deps[i] = Int32Array.from(depRanks.map((d) => posOfRank[d]!));
    plan.depLag[i] = new Float64Array(depRanks.length);
    if (node.kind === 'goal') {
      plan.kind[i] = KIND_GOAL;
      continue;
    }
    if (node.kind !== 'epic' && node.kind !== 'issue') continue;
    const ownSlip = Math.max(0, state.slip.get(id) ?? 0);
    if (!index.leafIds.has(id)) {
      plan.kind[i] = KIND_EPIC;
      continue; // a parent epic's slip is carried by its children
    }
    plan.kind[i] = KIND_LEAF;
    const parent = index.epicOfIssue.get(id)?.other ?? null;
    const epicSlip = parent ? Math.max(0, state.slip.get(parent) ?? 0) : 0;
    const open = statusOf(node) !== 'done';
    plan.open[i] = open ? 1 : 0;
    if (!open) continue;
    plan.effort[i] = effortOf(node, params);
    plan.slip[i] = ownSlip + epicSlip;
    if (epicSlip > 0) {
      // Sequencing inside a slipped epic is unchanged: undo the shared shift on internal dependencies.
      depRanks.forEach((d, k) => {
        const depId = scheduled[d]!;
        if (index.epicOfIssue.get(depId)?.other === parent) plan.depLag[i]![k] = -epicSlip;
      });
    }
    if (statusOf(node) === 'blocked') {
      const hasOpenBlocker = depRanks.some((d) => {
        const dep = index.nodes.get(scheduled[d]!)!;
        return (dep.kind === 'epic' || dep.kind === 'issue') && statusOf(dep) !== 'done';
      });
      if (!hasOpenBlocker) plan.externalDelay[i] = params.externalBlockDelayDays;
    }
    const assignee = index.assignee.get(id)?.other;
    const person = assignee ? index.nodes.get(assignee) : undefined;
    if (person && person.kind === 'person' && isPersonActive(person)) {
      plan.velocity[i] = velocityOf(person, state, params);
      if (state.removed.has(person.id)) {
        plan.mode[i] = MODE_SHOCK_ORPHAN;
      } else {
        plan.mode[i] = MODE_ASSIGNED;
        plan.outOfOffice[i] = Math.max(0, state.outOfOffice.get(person.id) ?? 0);
      }
      const queue = queueByPerson.get(person.id);
      if (queue) queue.push(i);
      else queueByPerson.set(person.id, [i]);
    } else {
      plan.mode[i] = MODE_UNOWNED;
    }
  }

  // Queue order: due date, then priority (most important first), then id. Nothing a shock can change.
  const due = new Float64Array(n);
  const weight = new Uint8Array(n);
  for (const queue of queueByPerson.values()) {
    for (const i of queue) {
      const node = index.nodes.get(ids[i]!)!;
      const day = toDayNumber((node as { dueDate?: string | null }).dueDate);
      due[i] = day === null ? Number.POSITIVE_INFINITY : businessDaysBetween(index.refDay, day);
      weight[i] = priorityWeight(node);
    }
  }
  for (const personId of [...queueByPerson.keys()].sort(compareIds)) {
    const queue = queueByPerson.get(personId)!;
    queue.sort((a, b) => {
      if (due[a] !== due[b]) return due[a]! < due[b]! ? -1 : 1;
      if (weight[a] !== weight[b]) return weight[b]! - weight[a]!;
      return plan.rank[a]! - plan.rank[b]!; // alphabetical id
    });
    plan.queues.push(Int32Array.from(queue));
  }
  return plan;
}

/** One forward pass. Deterministic when `sample` is omitted. */
export function runSchedule(plan: SchedulePlan, params: EngineParams, sample?: ScheduleSample): ScheduleRun {
  const n = plan.ids.length;
  const start = new Float64Array(n);
  const finish = new Float64Array(n);
  const binding = new Int32Array(n).fill(-1);
  const effort = new Float64Array(n);
  const ahead = new Float64Array(n);

  for (let i = 0; i < n; i++) {
    effort[i] = sample ? plan.effort[i]! * sample.effort[plan.rank[i]!]! : plan.effort[i]!;
  }
  for (const queue of plan.queues) {
    let sum = 0;
    for (let k = 0; k < queue.length; k++) {
      const i = queue[k]!;
      ahead[i] = sum;
      sum += effort[i]!;
    }
  }

  for (let i = 0; i < n; i++) {
    const deps = plan.deps[i]!;
    if (plan.kind[i] !== KIND_LEAF) {
      let latest = 0;
      let bind = -1;
      for (let k = 0; k < deps.length; k++) {
        const f = finish[deps[k]!]!;
        if (f > latest) {
          latest = f;
          bind = deps[k]!;
        }
      }
      finish[i] = latest;
      start[i] = 0;
      binding[i] = bind;
      continue;
    }
    if (plan.open[i] === 0) continue;
    const lag = plan.depLag[i]!;
    let gate = plan.externalDelay[i]!;
    let bind = -1;
    for (let k = 0; k < deps.length; k++) {
      const g = finish[deps[k]!]! + lag[k]!;
      if (g > gate) {
        gate = g;
        bind = deps[k]!;
      }
    }
    const e = effort[i]!;
    const v = plan.velocity[i]!;
    let ready: number;
    let duration: number;
    if (plan.mode[i] === MODE_ASSIGNED) {
      ready = plan.outOfOffice[i]! + ahead[i]! / v;
      duration = e / v;
    } else {
      const r = plan.rank[i]!;
      const pickup = params.orphanPickupDelayDays * (sample ? sample.pickup[r]! : 1);
      const ramp = params.coldRampUpFactor * (sample ? sample.ramp[r]! : 1);
      if (plan.mode[i] === MODE_SHOCK_ORPHAN) {
        ready = Math.max(pickup, ahead[i]! / v);
        duration = Math.max(e * ramp, e / v);
      } else {
        ready = pickup;
        duration = e * ramp;
      }
    }
    if (gate > ready) {
      start[i] = gate;
      binding[i] = bind;
    } else {
      start[i] = ready;
    }
    finish[i] = start[i]! + duration + plan.slip[i]!;
  }
  return { start, finish, binding };
}
