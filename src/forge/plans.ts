/**
 * Simulation and plan service shared by the Custom UI resolvers and the Rovo
 * actions: load the live graph, run the engine, keep the plan in storage so a
 * later "apply" works on exactly what the user saw.
 */

import { evaluatePlan, proposeRebalance, simulate } from '../engine';
import type { GraphNode, OrgGraph, PlanAction, RescuePlan, Shock, SimulationResult } from '../engine/types';
import type { Ctx } from './context';
import { loadOrgGraph } from './ingest/load';
import type { LoadResult, LoadScope } from './ingest/load';
import { newId, store } from './store';
import type { PlanRecord } from './store';

/** Plans larger than this are cut (and say so): a KVS value holds 240 KB. */
export const MAX_STORED_ACTIONS = 60;

export interface SimulationRun {
  load: LoadResult;
  result: SimulationResult;
}

export async function runSimulation(
  ctx: Ctx,
  args: { projectKey: string; shocks: Shock[]; scope?: LoadScope; monteCarlo?: { runs?: number; seed?: number | string } | false; graphBudgetMs?: number },
): Promise<SimulationRun> {
  const load = await loadOrgGraph({ projectKey: args.projectKey, cloudId: ctx.cloudId, siteUrl: ctx.siteUrl, scope: args.scope, graphBudgetMs: args.graphBudgetMs });
  const result = simulate(load.graph, args.shocks, { monteCarlo: args.monteCarlo === undefined ? false : args.monteCarlo });
  return { load, result };
}

/** A one-line description of the shocks, with the names the graph uses. */
export function describeShocks(graph: OrgGraph, shocks: readonly Shock[]): string {
  const label = (id: string): string => {
    const node = graph.nodes.find((n) => n.id === id);
    if (!node) return id;
    return node.key && node.kind !== 'person' && node.kind !== 'team' ? `${node.key} "${node.label}"` : node.label;
  };
  const parts = shocks.map((shock) => {
    if (shock.type === 'remove_person') return shock.outOfOfficeDays && shock.outOfOfficeDays > 0 ? `${label(shock.personId)} is out for ${shock.outOfOfficeDays} working days` : `${label(shock.personId)} leaves`;
    if (shock.type === 'slip') return `${label(shock.nodeId)} slips ${shock.businessDays} working days`;
    return `${label(shock.teamId)} loses ${shock.percent}% of its capacity`;
  });
  return parts.join('; ') || 'No shock';
}

function trimAction(action: PlanAction): PlanAction {
  // Keep what write-back and the brief need; drop the bulky score breakdowns of the runners-up.
  if (action.type === 'reassign_issue' || action.type === 'doc_handoff') {
    return { ...action, alternatives: action.alternatives.slice(0, 2).map((alt) => ({ ...alt, breakdown: { ...alt.breakdown } })) };
  }
  return action;
}

function nodeIdsOf(action: PlanAction): string[] {
  switch (action.type) {
    case 'reassign_issue':
      return [action.issueId, action.fromPersonId ?? '', action.toPersonId];
    case 'create_handover_task':
      return [action.linkedIssueId, action.assigneeId];
    case 'doc_handoff':
      return [action.docId, action.fromPersonId ?? '', action.toPersonId];
    case 'split_task':
      return [action.issueId, action.fromPersonId ?? '', ...action.parts.map((part) => part.personId)];
  }
}

/** Keep at most `max` work-moving actions, plus everything that only depends on what was kept. */
export function limitPlan(actions: PlanAction[], max: number | null | undefined): PlanAction[] {
  if (max === null || max === undefined || !(max >= 0)) return actions;
  const kept = new Set<string>();
  let moves = 0;
  for (const action of actions) {
    if (action.type === 'reassign_issue' || action.type === 'split_task') {
      if (moves < max) {
        kept.add(action.id);
        moves += 1;
      }
    }
  }
  for (const action of actions) {
    if (action.type === 'create_handover_task' || action.type === 'doc_handoff') {
      if (action.dependsOn.every((id) => kept.has(id))) kept.add(action.id);
    }
  }
  return actions.filter((action) => kept.has(action.id));
}

export interface CreatedPlan {
  record: PlanRecord;
  run: SimulationRun;
  /** The engine's full plan (for the UI). The stored record holds a trimmed copy. */
  plan: RescuePlan;
  truncated: boolean;
}

export async function createPlan(
  ctx: Ctx,
  args: { projectKey: string; shocks: Shock[]; scenarioId?: string | null; scope?: LoadScope; maxReassignments?: number | null; title?: string | null; graphBudgetMs?: number },
): Promise<CreatedPlan> {
  const run = await runSimulation(ctx, { projectKey: args.projectKey, shocks: args.shocks, scope: args.scope, graphBudgetMs: args.graphBudgetMs });
  const full = proposeRebalance(run.load.graph, run.result);
  let actions = limitPlan(full.actions, args.maxReassignments);
  const truncated = actions.length > MAX_STORED_ACTIONS;
  if (truncated) actions = limitPlan(actions, Math.floor(MAX_STORED_ACTIONS / 2)).slice(0, MAX_STORED_ACTIONS);

  let plan: RescuePlan = full;
  if (actions.length !== full.actions.length) {
    // The numbers must describe the plan that is actually stored: re-measure the subset.
    const evaluated = evaluatePlan(run.load.graph, run.result, { actions }, actions.map((a) => a.id));
    const lost = run.result.baseline.metrics.shipConfidence - run.result.shocked.metrics.shipConfidence;
    const won = evaluated.healed.metrics.shipConfidence - run.result.shocked.metrics.shipConfidence;
    plan = {
      ...full,
      actions,
      healed: evaluated.healed,
      metrics: { baseline: run.result.baseline.metrics, shocked: run.result.shocked.metrics, healed: evaluated.healed.metrics },
      recovery: {
        shipConfidence: { baseline: run.result.baseline.metrics.shipConfidence, shocked: run.result.shocked.metrics.shipConfidence, healed: evaluated.healed.metrics.shipConfidence },
        projectedSlipDays: { baseline: run.result.baseline.metrics.projectedSlipDays, shocked: run.result.shocked.metrics.projectedSlipDays, healed: evaluated.healed.metrics.projectedSlipDays },
        confidenceRecovered: lost > 0 ? Math.max(0, Math.min(1, Math.round((won / lost) * 10000) / 10000)) : 1,
      },
      notes: [...full.notes, `Limited to ${actions.filter((a) => a.type === 'reassign_issue' || a.type === 'split_task').length} reassignment(s) on request; the numbers are for this smaller plan.`],
    };
  }

  const byId = new Map<string, GraphNode>(run.load.graph.nodes.map((node) => [node.id, node]));
  const accountOf = new Map(run.load.people.map((p) => [p.nodeId, p.accountId]));
  const names: PlanRecord['names'] = {};
  for (const action of plan.actions) {
    for (const id of nodeIdsOf(action)) {
      const node = byId.get(id);
      if (!id || names[id] || !node) continue;
      names[id] = { label: node.label, key: node.kind === 'person' ? null : (node.key ?? null), url: node.url ?? null, accountId: accountOf.get(id) ?? null };
    }
  }

  const now = new Date().toISOString();
  const record: PlanRecord = {
    id: newId('pl'),
    title: args.title || describeShocks(run.load.graph, run.result.shocks),
    projectKey: args.projectKey,
    scenarioId: args.scenarioId ?? null,
    shocks: run.result.shocks,
    createdBy: ctx.accountId,
    createdAt: now,
    demo: run.load.meta.scope === 'demo',
    actions: plan.actions.map(trimAction),
    unresolved: plan.unresolved.slice(0, 30),
    notes: plan.notes.slice(0, 20),
    metrics: plan.metrics,
    recovery: plan.recovery,
    names,
    results: { reassign: {}, handover: {}, brief: null },
    log: [{ at: now, by: ctx.accountId, event: `Plan proposed for: ${describeShocks(run.load.graph, run.result.shocks)}` }],
  };
  await store.setPlan(record);
  return { record, run, plan, truncated };
}
