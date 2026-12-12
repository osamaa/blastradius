/**
 * Chaos engine: apply shocks, propagate the cascade, explain it.
 *
 * `simulate` is a pure function of (graph, shocks, options). It
 *   1. scores the baseline (no shocks) and fixes the commitments: each goal's
 *      target date, or the baseline projection where there is none;
 *   2. turns the shocks into a `ShockState` and re-runs the schedule;
 *   3. marks every node the shocks touch or make later, assigns it a wave by
 *      breadth-first hop distance from the epicentres along the edges that can
 *      carry an impact, and records the path as a causal chain;
 *   4. optionally repeats the schedule N times with sampled effort, pick-up
 *      delay and ramp-up (Monte Carlo) using a seeded PRNG.
 *
 * WAVES. Hop 0 is the epicentre (the removed person, the slipped epic, the cut
 * team). An impact travels person -> the work they are assigned / the things
 * they own / the docs they wrote, team -> member, work -> the work it blocks
 * (and the children of an epic it blocks), work item -> its epic, epic -> its
 * goal, slipped epic -> its open items. A node's wave is its shortest hop
 * distance, with everything beyond `maxWaves` (3) folded into the last wave.
 * When a node has several possible parents at the same distance, the causal
 * chain follows the one with the largest slip (ties: smallest id).
 *
 * MONTE CARLO. Per run and per work item: effort x Triangular(0.8, 1, 1.5)
 * (estimates are more often too low than too high), pick-up delay of unowned
 * work x Triangular(0.5, 1, 2), cold-start ramp-up x Triangular(0.8, 1, 1.35).
 * The baseline and the shocked state are run on the same draws, so their
 * difference is the effect of the shocks and not sampling noise. Percentiles
 * use the nearest-rank method.
 */

import { wholeDays } from './dates';
import {
  baseLoadOf,
  buildIndex,
  capacityOf,
  compareIds,
  describeNode,
  isPersonActive,
  priorityOf,
  resolveParams,
  type GraphIndex,
} from './graph';
import { evaluateLight, evaluateState, round, type Evaluation, type LightEvaluation } from './fragility';
import { mulberry32, normalizeSeed, triangular } from './prng';
import {
  emptyShockState,
  isAvailable,
  prepareSchedule,
  runSchedule,
  type SchedulePlan,
  type ScheduleRun,
  type ScheduleSample,
  type ShockState,
} from './schedule';
import type {
  CausalStep,
  Commitments,
  EdgeId,
  EdgeType,
  EngineParams,
  GraphNode,
  ImpactedNode,
  ImpactKind,
  Metrics,
  MetricsBarRow,
  MetricsDiff,
  MonteCarloOptions,
  MonteCarloResult,
  NodeId,
  OrgGraph,
  Severity,
  Shock,
  SimulateOptions,
  SimulationResult,
  SlipDistribution,
  Wave,
  WaveEdge,
} from './types';

// ---------------------------------------------------------------------------
// Shocks
// ---------------------------------------------------------------------------

export interface ShockApplication {
  state: ShockState;
  /** The shocks that had a valid target, with their values clamped. */
  applied: Shock[];
  epicentres: NodeId[];
  /** team -> percent cut. */
  cutTeams: Map<NodeId, number>;
  warnings: string[];
}

/** Combine a list of shocks into one state. Invalid shocks are skipped and reported, never thrown. */
export function applyShocks(index: GraphIndex, shocks: readonly Shock[] | null | undefined): ShockApplication {
  const state = emptyShockState();
  const applied: Shock[] = [];
  const epicentres: NodeId[] = [];
  const cutTeams = new Map<NodeId, number>();
  const warnings: string[] = [];
  const mark = (id: NodeId): void => {
    if (!epicentres.includes(id)) epicentres.push(id);
  };
  for (const shock of Array.isArray(shocks) ? shocks : []) {
    if (!shock || typeof shock !== 'object') {
      warnings.push('Ignored a malformed shock.');
      continue;
    }
    if (shock.type === 'remove_person') {
      const person = index.nodes.get(shock.personId);
      if (!person || person.kind !== 'person') {
        warnings.push(`Ignored remove_person: ${String(shock.personId)} is not a person in the graph.`);
        continue;
      }
      if (!isPersonActive(person)) {
        warnings.push(`Ignored remove_person: ${person.label} is already inactive.`);
        continue;
      }
      const days = shock.outOfOfficeDays;
      if (typeof days === 'number' && Number.isFinite(days) && days > 0) {
        const whole = Math.ceil(days);
        state.outOfOffice.set(person.id, Math.max(state.outOfOffice.get(person.id) ?? 0, whole));
        applied.push({ type: 'remove_person', personId: person.id, outOfOfficeDays: whole });
      } else {
        state.removed.add(person.id);
        applied.push({ type: 'remove_person', personId: person.id });
      }
      mark(person.id);
    } else if (shock.type === 'slip') {
      const node = index.nodes.get(shock.nodeId);
      const days = shock.businessDays;
      if (!node || (node.kind !== 'epic' && node.kind !== 'issue')) {
        warnings.push(`Ignored slip: ${String(shock.nodeId)} is not an epic or issue in the graph.`);
        continue;
      }
      if (!(typeof days === 'number' && Number.isFinite(days) && days > 0)) {
        warnings.push(`Ignored slip on ${node.label}: the number of business days must be positive.`);
        continue;
      }
      const whole = Math.ceil(days);
      state.slip.set(node.id, (state.slip.get(node.id) ?? 0) + whole);
      applied.push({ type: 'slip', nodeId: node.id, businessDays: whole });
      mark(node.id);
    } else if (shock.type === 'cut_capacity') {
      const team = index.nodes.get(shock.teamId);
      const percent = shock.percent;
      if (!team || team.kind !== 'team') {
        warnings.push(`Ignored cut_capacity: ${String(shock.teamId)} is not a team in the graph.`);
        continue;
      }
      if (!(typeof percent === 'number' && Number.isFinite(percent) && percent > 0)) {
        warnings.push(`Ignored cut_capacity on ${team.label}: the percentage must be positive.`);
        continue;
      }
      const clamped = Math.min(95, percent);
      cutTeams.set(team.id, Math.max(cutTeams.get(team.id) ?? 0, clamped));
      applied.push({ type: 'cut_capacity', teamId: team.id, percent: clamped });
      mark(team.id);
    } else {
      warnings.push(`Ignored a shock of unknown type "${String((shock as { type?: unknown }).type)}".`);
    }
  }
  // A person in several cut teams takes the deepest cut once, not the product.
  for (const [teamId, percent] of cutTeams) {
    for (const ref of index.membersOfTeam.get(teamId) ?? []) {
      const factor = 1 - percent / 100;
      state.capacityFactor.set(ref.other, Math.min(state.capacityFactor.get(ref.other) ?? 1, factor));
    }
  }
  // Gone beats out-of-office.
  for (const personId of state.removed) state.outOfOffice.delete(personId);
  // The parts of a split task carry the slip of the item they came from.
  if (state.slip.size > 0 && index.partsOfRoot.size > 0) {
    for (const leaf of index.leaves) {
      const root = leaf.derivedFrom;
      if (typeof root === 'string' && state.slip.has(root)) state.slip.set(leaf.id, (state.slip.get(leaf.id) ?? 0) + state.slip.get(root)!);
    }
  }
  return { state, applied, epicentres, cutTeams, warnings };
}

// ---------------------------------------------------------------------------
// Scenario evaluation (shared with the rebalance optimizer)
// ---------------------------------------------------------------------------

export interface Scenario {
  index: GraphIndex;
  state: ShockState;
  plan: SchedulePlan;
  run: ScheduleRun;
  evaluation: Evaluation;
}

export function computeScenario(
  index: GraphIndex,
  state: ShockState,
  params: EngineParams,
  pinned: Commitments | null,
): Scenario {
  const plan = prepareSchedule(index, state, params);
  const run = runSchedule(plan, params);
  const evaluation = evaluateState(index, state, params, plan, run, pinned);
  return { index, state, plan, run, evaluation };
}

/** A scenario scored only as far as the rebalance search needs. */
export interface LightScenario {
  index: GraphIndex;
  state: ShockState;
  plan: SchedulePlan;
  run: ScheduleRun;
  light: LightEvaluation;
}

export function computeLightScenario(index: GraphIndex, state: ShockState, params: EngineParams): LightScenario {
  const plan = prepareSchedule(index, state, params);
  const run = runSchedule(plan, params);
  return { index, state, plan, run, light: evaluateLight(index, state, params, plan) };
}

// ---------------------------------------------------------------------------
// Metrics helpers
// ---------------------------------------------------------------------------

const METRIC_INFO: Array<{ key: keyof Metrics; label: string; unit: string; higherIsBetter: boolean }> = [
  { key: 'shipConfidence', label: 'Ship Confidence', unit: '/100', higherIsBetter: true },
  { key: 'blockedItems', label: 'Blocked Items', unit: 'items', higherIsBetter: false },
  { key: 'orphanedItems', label: 'Orphaned Items', unit: 'items', higherIsBetter: false },
  { key: 'orphanedDocs', label: 'Orphaned Docs', unit: 'docs', higherIsBetter: false },
  { key: 'projectedSlipDays', label: 'Projected Slip', unit: 'business days', higherIsBetter: false },
  { key: 'spofCount', label: 'SPOF Count', unit: 'epics & docs', higherIsBetter: false },
  { key: 'atRiskGoals', label: 'Goals At Risk', unit: 'goals', higherIsBetter: false },
  { key: 'divergentDocs', label: 'Divergent Docs', unit: 'docs', higherIsBetter: false },
];

/** Per-metric before / after / delta, with whether the change is good or bad. */
export function diffMetrics(before: Metrics, after: Metrics): MetricsDiff {
  const out = {} as MetricsDiff;
  for (const info of METRIC_INFO) {
    const b = before[info.key];
    const a = after[info.key];
    const delta = a - b;
    const better = info.higherIsBetter ? delta > 0 : delta < 0;
    out[info.key] = { before: b, after: a, delta, direction: delta === 0 ? 'same' : better ? 'better' : 'worse' };
  }
  return out;
}

/** Rows for the Before / Shocked / Healed bar. `healed` is null until a rescue plan exists. */
export function metricsBar(baseline: Metrics, shocked: Metrics, healed?: Metrics | null): MetricsBarRow[] {
  return METRIC_INFO.map((info) => ({
    ...info,
    baseline: baseline[info.key],
    shocked: shocked[info.key],
    healed: healed ? healed[info.key] : null,
  }));
}

// ---------------------------------------------------------------------------
// Cascade
// ---------------------------------------------------------------------------

const SEVERITY_ORDER: Severity[] = ['low', 'medium', 'high', 'critical'];

function maxSeverity(a: Severity, b: Severity): Severity {
  return SEVERITY_ORDER.indexOf(a) >= SEVERITY_ORDER.indexOf(b) ? a : b;
}

/** Severity from slip alone: 15+ business days critical, 8+ high, 3+ medium. */
export function severityOfSlip(slipDays: number): Severity {
  return slipDays >= 15 ? 'critical' : slipDays >= 8 ? 'high' : slipDays >= 3 ? 'medium' : 'low';
}

function days(n: number): string {
  return `${n} business day${n === 1 ? '' : 's'}`;
}

interface Link {
  fromId: NodeId;
  toId: NodeId;
  type: EdgeType;
  edgeIds: EdgeId[];
  /** How the impact travels; selects the sentence. */
  via: 'assigned' | 'owned' | 'contributed' | 'member' | 'blocks' | 'blocks_epic' | 'child' | 'supports' | 'contains';
  /** The epic in between, for `blocks_epic`. */
  throughId?: NodeId;
}

interface CascadeInput {
  index: GraphIndex;
  params: EngineParams;
  shocks: ShockApplication;
  baseline: Scenario;
  shocked: Scenario;
}

function buildCascade(input: CascadeInput): { impacts: ImpactedNode[]; waves: Wave[] } {
  const { index, params, shocks, baseline, shocked } = input;
  const { state } = shocks;
  const baseSchedule = baseline.evaluation.snapshot.schedule;
  const shockSchedule = shocked.evaluation.snapshot.schedule;
  const slipOf = (id: NodeId): number => {
    const b = baseSchedule[id];
    const s = shockSchedule[id];
    return b && s ? Math.max(0, s.finishDay - b.finishDay) : 0;
  };
  const label = (id: NodeId): string => describeNode(index.nodes.get(id));

  // --- which nodes are impacted, and how -----------------------------------
  const kinds = new Map<NodeId, ImpactKind>();
  const set = (id: NodeId, kind: ImpactKind): void => {
    if (!kinds.has(id)) kinds.set(id, kind);
  };
  for (const id of shocks.epicentres) {
    const node = index.nodes.get(id)!;
    if (node.kind === 'person') set(id, state.removed.has(id) ? 'removed' : 'unavailable');
    else if (node.kind === 'team') set(id, 'capacity_cut');
    else set(id, 'slipped');
  }
  for (const personId of [...state.capacityFactor.keys()].sort(compareIds)) {
    if (isAvailable(index, state, personId)) set(personId, 'capacity_reduced');
  }
  for (const id of shocked.evaluation.orphaned) if (!baseline.evaluation.orphaned.has(id)) set(id, 'orphaned');
  for (const id of shocked.evaluation.stalled) set(id, 'stalled');
  for (const personId of state.removed) {
    for (const ref of index.ownedNodes.get(personId) ?? []) {
      const node = index.nodes.get(ref.other)!;
      if (node.kind === 'epic') set(node.id, 'orphaned');
      if (node.kind === 'goal') set(node.id, slipOf(node.id) > 0 ? 'at_risk' : 'orphaned');
    }
  }
  const knowledgeLossShare = new Map<NodeId, number>();
  for (const doc of index.docs) {
    const before = baseline.evaluation.busFactor.get(doc.id);
    const after = shocked.evaluation.busFactor.get(doc.id);
    if (!before || !after || before.busFactor === 0) continue;
    const lost = before.holders.filter((h) => state.removed.has(h.personId));
    if (lost.length === 0) continue;
    if (after.busFactor === 0) set(doc.id, 'orphaned_doc');
    else if (before.busFactor === 1 && state.removed.has(before.holders[0]!.personId)) {
      set(doc.id, 'knowledge_loss');
      knowledgeLossShare.set(doc.id, before.holders[0]!.share);
    }
  }
  for (const id of shocked.evaluation.blocked) if (!baseline.evaluation.blocked.has(id)) set(id, 'blocked');
  for (const id of shocked.plan.ids) {
    if (kinds.has(id) || slipOf(id) <= 0) continue;
    set(id, index.nodes.get(id)!.kind === 'goal' ? 'at_risk' : 'delayed');
  }

  const affectedByTiming = (id: NodeId): boolean => {
    const kind = kinds.get(id);
    return slipOf(id) > 0 || kind === 'blocked';
  };

  // --- the edges an impact can travel along ---------------------------------
  const outgoing = (fromId: NodeId): Link[] => {
    const node = index.nodes.get(fromId)!;
    const links: Link[] = [];
    const add = (link: Link): void => {
      if (kinds.has(link.toId) && link.toId !== fromId) links.push(link);
    };
    if (node.kind === 'person') {
      for (const workId of index.assignedWork.get(fromId) ?? []) {
        const ref = index.assignee.get(workId)!;
        const kind = kinds.get(workId);
        if (kind === 'orphaned' || kind === 'stalled' || slipOf(workId) > 0) {
          add({ fromId, toId: workId, type: ref.edge.type, edgeIds: [ref.edge.id], via: 'assigned' });
        }
      }
      if (state.removed.has(fromId)) {
        for (const ref of index.ownedNodes.get(fromId) ?? []) {
          const target = index.nodes.get(ref.other)!;
          if (target.kind === 'issue' || index.leafIds.has(target.id)) continue; // leaves are covered above
          add({ fromId, toId: ref.other, type: 'owned_by', edgeIds: [ref.edge.id], via: 'owned' });
        }
        for (const ref of index.contributionsBy.get(fromId) ?? []) {
          if (index.nodes.get(ref.other)!.kind !== 'doc') continue;
          add({ fromId, toId: ref.other, type: 'contributed_to', edgeIds: [ref.edge.id], via: 'contributed' });
        }
      }
    } else if (node.kind === 'team') {
      for (const ref of index.membersOfTeam.get(fromId) ?? []) {
        if (kinds.get(ref.other) === 'capacity_reduced') {
          add({ fromId, toId: ref.other, type: 'member_of', edgeIds: [ref.edge.id], via: 'member' });
        }
      }
    } else if (node.kind === 'epic' || node.kind === 'issue') {
      for (const ref of index.dependentsOf.get(fromId) ?? []) {
        if (affectedByTiming(ref.other)) {
          add({ fromId, toId: ref.other, type: 'blocks', edgeIds: [ref.edge.id], via: 'blocks' });
        }
        for (const child of index.childrenOfEpic.get(ref.other) ?? []) {
          if (affectedByTiming(child.other)) {
            add({
              fromId,
              toId: child.other,
              type: 'blocks',
              edgeIds: [ref.edge.id, child.edge.id],
              via: 'blocks_epic',
              throughId: ref.other,
            });
          }
        }
      }
      const parent = index.epicOfIssue.get(fromId);
      if (parent && slipOf(parent.other) > 0) {
        add({ fromId, toId: parent.other, type: 'child_of', edgeIds: [parent.edge.id], via: 'child' });
      }
      if (node.kind === 'epic') {
        for (const ref of index.goalsOfEpic.get(fromId) ?? []) {
          if (slipOf(ref.other) > 0) {
            add({ fromId, toId: ref.other, type: 'supports', edgeIds: [ref.edge.id], via: 'supports' });
          }
        }
        if ((state.slip.get(fromId) ?? 0) > 0) {
          for (const child of index.childrenOfEpic.get(fromId) ?? []) {
            if (slipOf(child.other) > 0) {
              add({ fromId, toId: child.other, type: 'child_of', edgeIds: [child.edge.id], via: 'contains' });
            }
          }
        }
      }
    }
    return links;
  };

  // --- breadth-first waves --------------------------------------------------
  // Ownership and authorship links mark a node as hit but carry no delay: an epic that lost its
  // owner is in wave 1, yet the delay it passes to its goal is explained through its late work.
  // So a node can be reached twice: structurally (`sHop`) and through timing (`tHop`). Only the
  // timing reach propagates further.
  const isStructural = (link: Link): boolean => link.via === 'owned' || link.via === 'contributed';
  const tHop = new Map<NodeId, number>();
  const tParent = new Map<NodeId, Link>();
  const sHop = new Map<NodeId, number>();
  const sParent = new Map<NodeId, Link>();
  const linksByLevel: Link[][] = [];
  const pickParent = (links: Link[]): Link => {
    let best = links[0]!;
    for (const link of links) {
      const a = slipOf(link.fromId);
      const b = slipOf(best.fromId);
      if (a > b || (a === b && compareIds(link.fromId, best.fromId) < 0)) best = link;
    }
    return best;
  };
  let frontier = [...shocks.epicentres].sort(compareIds);
  for (const id of frontier) tHop.set(id, 0);
  let level = 0;
  while (frontier.length > 0) {
    const foundT = new Map<NodeId, Link[]>();
    const foundS = new Map<NodeId, Link[]>();
    for (const fromId of frontier) {
      for (const link of outgoing(fromId)) {
        if (tHop.has(link.toId)) continue;
        const found = isStructural(link) ? foundS : foundT;
        if (found === foundS && sHop.has(link.toId)) continue;
        const list = found.get(link.toId);
        if (list) list.push(link);
        else found.set(link.toId, [link]);
      }
    }
    level++;
    const levelLinks: Link[] = [];
    const next = [...foundT.keys()].sort(compareIds);
    for (const id of next) {
      const links = foundT.get(id)!;
      tHop.set(id, level);
      tParent.set(id, pickParent(links));
      levelLinks.push(...links);
    }
    for (const id of [...foundS.keys()].sort(compareIds)) {
      if (tHop.has(id)) continue; // reached through timing at the same distance: that explanation wins
      const links = foundS.get(id)!;
      sHop.set(id, level);
      sParent.set(id, pickParent(links));
      levelLinks.push(...links);
    }
    linksByLevel[level] = levelLinks;
    frontier = next;
  }
  /** Shortest reach of either kind; a structural reach wins only when it is strictly shorter. */
  const displayHop = (id: NodeId): number | undefined => {
    const t = tHop.get(id);
    const st = sHop.get(id);
    if (t === undefined) return st;
    return st !== undefined && st < t ? st : t;
  };
  const displayParent = (id: NodeId): Link | undefined => {
    const t = tHop.get(id);
    const st = sHop.get(id);
    return st !== undefined && (t === undefined || st < t) ? sParent.get(id) : tParent.get(id);
  };

  // --- sentences ------------------------------------------------------------
  const lateness = (id: NodeId): string => {
    const kind = kinds.get(id);
    const slip = slipOf(id);
    if (kind === 'orphaned' && index.leafIds.has(id)) return slip > 0 ? `has no owner and now finishes ${days(slip)} later` : 'has no owner';
    if (kind === 'stalled') return slip > 0 ? `is stalled and now finishes ${days(slip)} later` : 'is stalled';
    return slip > 0 ? `now finishes ${days(slip)} later` : 'is itself held up';
  };
  const shockSentence = (id: NodeId): string => {
    const node = index.nodes.get(id)!;
    const kind = kinds.get(id);
    if (kind === 'removed') return `${node.label} leaves the organisation.`;
    if (kind === 'unavailable') return `${node.label} is out of office for ${days(state.outOfOffice.get(id) ?? 0)}.`;
    if (kind === 'capacity_cut') return `${node.label} loses ${round(shocks.cutTeams.get(id) ?? 0, 1)}% of its capacity.`;
    return `${label(id)} slips by ${days(state.slip.get(id) ?? 0)}.`;
  };
  const sentence = (link: Link): string => {
    const from = index.nodes.get(link.fromId)!;
    const to = label(link.toId);
    switch (link.via) {
      case 'assigned': {
        if (state.removed.has(from.id)) return `${to} was assigned to ${from.label} and now has no owner.`;
        const out = state.outOfOffice.get(from.id) ?? 0;
        if (out > 0) return `${to} is assigned to ${from.label} and stalls while they are away (${days(out)}).`;
        const factor = state.capacityFactor.get(from.id) ?? 1;
        return `${to} is assigned to ${from.label}, who now has ${Math.round(factor * 100)}% of their usual capacity.`;
      }
      case 'owned': {
        const lost = (index.childrenOfEpic.get(link.toId) ?? []).filter(
          (child) => kinds.get(child.other) === 'orphaned' && index.assignee.get(child.other)?.other === from.id,
        ).length;
        const also = lost > 0 ? `, and ${lost} of its work item${lost === 1 ? '' : 's'} ${lost === 1 ? 'loses its' : 'lose their'} assignee` : '';
        return `${to} loses its accountable owner, ${from.label}${also}.`;
      }
      case 'contributed': {
        if (kinds.get(link.toId) === 'orphaned_doc') {
          return `${from.label} was the last active contributor to ${to}; nobody who knows it is left.`;
        }
        const share = Math.round((knowledgeLossShare.get(link.toId) ?? 0) * 100);
        return `${from.label} held ${share}% of the knowledge of ${to}; it now rests on the remaining contributors.`;
      }
      case 'member': {
        const person = from.kind === 'team' ? index.nodes.get(link.toId)! : from;
        const factor = state.capacityFactor.get(link.toId) ?? 1;
        const before = person.kind === 'person' ? Math.max(0, capacityOf(person, params) - baseLoadOf(person)) : 0;
        return `${person.label} is a member of ${from.label}; the time they have for this work drops from ${round(before, 2)} to ${round(before * factor, 2)} days per week.`;
      }
      case 'blocks':
        return `${to} cannot start until ${label(link.fromId)} is finished, which ${lateness(link.fromId)}.`;
      case 'blocks_epic':
        return `${to} is part of ${label(link.throughId!)}, which is blocked by ${label(link.fromId)}; that ${lateness(link.fromId)}.`;
      case 'child':
        return `${to} cannot finish before its work item ${label(link.fromId)}, which ${lateness(link.fromId)}.`;
      case 'supports': {
        const goal = shocked.evaluation.snapshot.goals.find((g) => g.goalId === link.toId);
        const past = goal && goal.slipDays > 0 ? `, ${days(goal.slipDays)} past its commitment` : ', still inside its commitment';
        return `${to} depends on ${label(link.fromId)}, which ${lateness(link.fromId)}; the goal is now projected for ${goal?.projectedFinishDate ?? 'later'}${past}.`;
      }
      case 'contains':
        return `${to} is part of ${label(link.fromId)}; its remaining work shifts by ${days(state.slip.get(link.fromId) ?? 0)}.`;
    }
  };

  // --- severity -------------------------------------------------------------
  const severityOf = (id: NodeId, node: GraphNode, kind: ImpactKind): Severity => {
    const slip = slipOf(id);
    const bySlip = severityOfSlip(slip);
    const priority = priorityOf(node);
    const important = priority === 'high' || priority === 'critical';
    switch (kind) {
      case 'removed':
        return 'critical';
      case 'unavailable': {
        const out = state.outOfOffice.get(id) ?? 0;
        return out >= 10 ? 'high' : out >= 5 ? 'medium' : 'low';
      }
      case 'slipped':
        return bySlip;
      case 'capacity_cut':
      case 'capacity_reduced': {
        const cut = kind === 'capacity_cut' ? (shocks.cutTeams.get(id) ?? 0) : (1 - (state.capacityFactor.get(id) ?? 1)) * 100;
        return cut >= 50 ? 'high' : cut >= 25 ? 'medium' : 'low';
      }
      case 'orphaned':
        if (node.kind === 'goal') return 'medium';
        return maxSeverity(bySlip, important && index.leafIds.has(id) ? 'high' : 'medium');
      case 'orphaned_doc':
        return priority === 'critical' ? 'critical' : important ? 'high' : 'medium';
      case 'knowledge_loss':
        return important ? 'medium' : 'low';
      case 'at_risk': {
        const goal = shocked.evaluation.snapshot.goals.find((g) => g.goalId === id);
        const past = goal?.slipDays ?? 0;
        return past > 10 ? 'critical' : past > 0 ? 'high' : slip >= 5 ? 'medium' : 'low';
      }
      default:
        return priority === 'critical' && slip > 0 && bySlip !== 'critical'
          ? SEVERITY_ORDER[SEVERITY_ORDER.indexOf(bySlip) + 1]!
          : bySlip;
    }
  };

  // --- assemble -------------------------------------------------------------
  // A step is written once and shared by every chain that passes through it, so a long dependency
  // chain costs one sentence per edge rather than one per (node, edge) pair.
  const steps = new Map<Link, CausalStep>();
  const stepOf = (link: Link): CausalStep => {
    let step = steps.get(link);
    if (!step) {
      step = { fromId: link.fromId, toId: link.toId, edgeType: link.type, edgeIds: link.edgeIds, reason: sentence(link) };
      steps.set(link, step);
    }
    return step;
  };
  const shockSteps = new Map<NodeId, CausalStep>();
  const shockStepOf = (id: NodeId): CausalStep => {
    let step = shockSteps.get(id);
    if (!step) {
      step = { fromId: id, toId: id, edgeType: 'shock', edgeIds: [], reason: shockSentence(id) };
      shockSteps.set(id, step);
    }
    return step;
  };
  const maxWave = params.maxWaves;
  let deepest = 0;
  for (const h of tHop.values()) deepest = Math.max(deepest, h);
  for (const h of sHop.values()) deepest = Math.max(deepest, h);
  const impacts: ImpactedNode[] = [];
  for (const [id, kind] of kinds) {
    const node = index.nodes.get(id)!;
    // A node that no edge explains should not exist; if one does, park it in the last wave rather than hide it.
    const h = displayHop(id) ?? deepest + 1;
    const chain: CausalStep[] = [];
    let link = displayParent(id);
    let cursor: NodeId = id;
    const guard = new Set<NodeId>();
    while (link && !guard.has(cursor)) {
      guard.add(cursor);
      chain.push(stepOf(link));
      cursor = link.fromId;
      link = tParent.get(cursor); // everything upstream of the first step travelled through timing
    }
    if (tHop.get(cursor) === 0) chain.push(shockStepOf(cursor));
    chain.reverse();
    impacts.push({
      nodeId: id,
      nodeKind: node.kind,
      wave: Math.min(h, maxWave),
      hop: h,
      kind,
      severity: severityOf(id, node, kind),
      slipDays: slipOf(id),
      causalChain: chain,
    });
  }
  impacts.sort(
    (a, b) =>
      a.wave - b.wave ||
      SEVERITY_ORDER.indexOf(b.severity) - SEVERITY_ORDER.indexOf(a.severity) ||
      b.slipDays - a.slipDays ||
      compareIds(a.nodeId, b.nodeId),
  );

  const waves: Wave[] = [];
  const waveAt = (n: number): Wave => {
    let wave = waves.find((w) => w.wave === n);
    if (!wave) {
      wave = { wave: n, nodeIds: [], edges: [] };
      waves.push(wave);
    }
    return wave;
  };
  for (const impact of impacts) waveAt(impact.wave).nodeIds.push(impact.nodeId);
  linksByLevel.forEach((links, lvl) => {
    if (!links || links.length === 0) return;
    const wave = waveAt(Math.min(lvl, maxWave));
    for (const link of links) {
      const edge: WaveEdge = {
        fromId: link.fromId,
        toId: link.toId,
        type: link.type,
        edgeIds: link.edgeIds,
        primary: link === tParent.get(link.toId) || link === sParent.get(link.toId),
      };
      wave.edges.push(edge);
    }
  });
  waves.sort((a, b) => a.wave - b.wave);
  for (const wave of waves) {
    wave.edges.sort((a, b) => compareIds(a.toId, b.toId) || compareIds(a.fromId, b.fromId));
  }
  return { impacts, waves };
}

// ---------------------------------------------------------------------------
// Monte Carlo
// ---------------------------------------------------------------------------

function distribution(samples: number[]): SlipDistribution {
  const sorted = [...samples].sort((a, b) => a - b);
  const n = sorted.length;
  const at = (q: number): number => (n === 0 ? 0 : sorted[Math.min(n - 1, Math.max(0, Math.ceil(q * n) - 1))]!);
  let sum = 0;
  let missed = 0;
  for (const s of sorted) {
    sum += s;
    if (s > 0) missed++;
  }
  return {
    p50: at(0.5),
    p80: at(0.8),
    p95: at(0.95),
    mean: n === 0 ? 0 : round(sum / n, 2),
    missProbability: n === 0 ? 0 : round(missed / n, 4),
  };
}

export const DEFAULT_MONTE_CARLO_RUNS = 500;

/** Sampled slip per deliverable for one or more plans built on the SAME graph index. */
export function sampleSlips(
  plans: SchedulePlan[],
  params: EngineParams,
  commitments: Commitments,
  ids: NodeId[],
  options: MonteCarloOptions,
): { seed: number; runs: number; slips: number[][][]; worst: number[][] } {
  const runs = Math.min(20000, Math.max(1, Math.floor(typeof options.runs === 'number' && options.runs > 0 ? options.runs : DEFAULT_MONTE_CARLO_RUNS)));
  const seed = normalizeSeed(options.seed);
  const rng = mulberry32(seed);
  const n = plans[0]?.ids.length ?? 0;
  const sample: ScheduleSample = { effort: new Float64Array(n), pickup: new Float64Array(n), ramp: new Float64Array(n) };
  const slips = plans.map(() => ids.map(() => new Array<number>(runs)));
  const worst = plans.map(() => new Array<number>(runs));
  for (let r = 0; r < runs; r++) {
    for (let k = 0; k < n; k++) {
      sample.effort[k] = triangular(rng(), 0.8, 1, 1.5);
      sample.pickup[k] = triangular(rng(), 0.5, 1, 2);
      sample.ramp[k] = triangular(rng(), 0.8, 1, 1.35);
    }
    plans.forEach((plan, p) => {
      const run = runSchedule(plan, params, sample);
      let max = 0;
      ids.forEach((id, g) => {
        const i = plan.pos.get(id);
        const slip = i === undefined ? 0 : Math.max(0, wholeDays(run.finish[i]!) - (commitments[id] ?? 0));
        slips[p]![g]![r] = slip;
        if (slip > max) max = slip;
      });
      worst[p]![r] = max;
    });
  }
  return { seed, runs, slips, worst };
}

function runMonteCarlo(
  baseline: Scenario,
  shocked: Scenario,
  params: EngineParams,
  commitments: Commitments,
  options: MonteCarloOptions,
): MonteCarloResult {
  const ids = baseline.evaluation.deliverables;
  const sampled = sampleSlips([baseline.plan, shocked.plan], params, commitments, ids, options);
  const goalIds = new Set(baseline.index.goals.map((g) => g.id));
  return {
    seed: sampled.seed,
    runs: sampled.runs,
    goals: ids
      .map((id, g) => ({ goalId: id, baseline: distribution(sampled.slips[0]![g]!), shocked: distribution(sampled.slips[1]![g]!) }))
      .filter((entry) => goalIds.has(entry.goalId)),
    overall: { baseline: distribution(sampled.worst[0]!), shocked: distribution(sampled.worst[1]!) },
  };
}

export { distribution as slipDistribution };

// ---------------------------------------------------------------------------
// Public entry point
// ---------------------------------------------------------------------------

/**
 * Run a what-if. Pure and deterministic: the graph is never mutated, and the
 * same graph, shocks and options always give the same result. Never throws on
 * sparse or malformed data; anything ignored is listed in `warnings`.
 */
export function simulate(
  graph: OrgGraph,
  shocks?: readonly Shock[] | null,
  options?: SimulateOptions | null,
): SimulationResult {
  const params = resolveParams(options?.params);
  const index = buildIndex(graph);
  const baseline = computeScenario(index, emptyShockState(), params, options?.commitments ?? null);
  const commitments = baseline.evaluation.commitments;
  const application = applyShocks(index, shocks);
  const shocked = computeScenario(index, application.state, params, commitments);
  const cascade = buildCascade({ index, params, shocks: application, baseline, shocked });
  const monteCarlo = options?.monteCarlo
    ? runMonteCarlo(baseline, shocked, params, commitments, options.monteCarlo)
    : null;
  return {
    referenceDate: index.referenceDate,
    shocks: application.applied,
    params,
    epicentres: application.epicentres,
    impacts: cascade.impacts,
    waves: cascade.waves,
    baseline: baseline.evaluation.snapshot,
    shocked: shocked.evaluation.snapshot,
    diff: diffMetrics(baseline.evaluation.snapshot.metrics, shocked.evaluation.snapshot.metrics),
    commitments,
    monteCarlo,
    warnings: [...index.warnings, ...baseline.plan.warnings, ...application.warnings],
  };
}

/** The causal chain of a node as plain sentences, or an empty list when the node is not impacted. */
export function explainImpact(result: SimulationResult, nodeId: NodeId): string[] {
  const impact = result.impacts.find((i) => i.nodeId === nodeId);
  return impact ? impact.causalChain.map((step) => step.reason) : [];
}
