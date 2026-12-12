/**
 * Rovo action handlers for the Rebalance agent.
 *
 * Verified live (docs/PLATFORM_NOTES.md section 4): the user is
 * `context.principal.accountId`; `payload.context` carries `cloudId` and
 * `accountId` but no reliable project, and inputs are LLM-extracted. So the
 * acting user comes from the context, every input is validated, and plans are
 * loaded from storage by id. Results are compact: the model needs the numbers
 * and the names, not the whole graph.
 *
 * No handler throws: a failure is returned as `{ error, hint }` for the agent
 * to relay.
 */

import { demoSeedBlueprint } from '../data/demo-org';
import type { ImpactedNode, OrgGraph, PlanAction, SimulationResult } from '../engine/types';
import { simulate } from '../engine';
import type { Ctx } from './context';
import { jira } from './http';
import { isProjectKey, loadOrgGraph } from './ingest/load';
import type { LoadResult } from './ingest/load';
import { createPlan } from './plans';
import { resolveShock, toNumber } from './resolve';
import { newId, store } from './store';
import type { PlanRecord } from './store';
import { applyReassignments as writeReassignments, createHandoverTasks as writeHandoverTasks, publishRecoveryBrief as writeBrief } from './writeback';
import type { WriteBackResult } from './writeback';

type Payload = Record<string, unknown> & { context?: { accountId?: unknown; cloudId?: unknown; jira?: { projectKey?: unknown; issueKey?: unknown } } };
type ActionContext = { principal?: { accountId?: unknown }; installContext?: unknown } | null | undefined;

const str = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');
const PERSONA_NAMES: Record<string, string> = Object.fromEntries(demoSeedBlueprint('2026-01-05').personas.map((p) => [p.demoKey, p.name]));

async function actionCtx(payload: Payload, context: ActionContext): Promise<Ctx | { error: string }> {
  const accountId = str(context?.principal?.accountId) || str(payload?.context?.accountId);
  const cloudId = str(payload?.context?.cloudId) || (/site\/([^/]+)$/.exec(str(context?.installContext))?.[1] ?? '');
  if (!accountId) return { error: 'BlastRadius could not tell who is asking, so it did nothing.' };
  const info = await jira<{ baseUrl?: string }>('GET', '/rest/api/3/serverInfo');
  return { accountId, cloudId, siteUrl: (info.body?.baseUrl ?? '').replace(/\/+$/, '') };
}

async function projectFor(payload: Payload, ctx: Ctx): Promise<string | { error: string; hint: string }> {
  const candidates = [str(payload.projectKey).toUpperCase(), str(payload.context?.jira?.projectKey).toUpperCase(), str(payload.context?.jira?.issueKey).toUpperCase().split('-')[0] ?? ''];
  for (const key of candidates) if (isProjectKey(key)) return key;
  const last = await store.getLast(ctx.accountId);
  if (last && isProjectKey(last.projectKey)) return last.projectKey;
  const seeds = await store.listSeeds();
  if (seeds.length === 1 && isProjectKey(seeds[0]?.value.projectKey)) return seeds[0]?.value.projectKey as string;
  return { error: 'No Jira project was given.', hint: 'Ask the user for the Jira project key (for example MC), then call the action again with projectKey.' };
}

function nodeLabel(graph: OrgGraph, id: string | null | undefined): string {
  if (!id) return 'nobody';
  const node = graph.nodes.find((n) => n.id === id);
  if (!node) return id;
  return node.key && node.kind !== 'person' && node.kind !== 'team' ? `${node.key} ${node.label}` : node.label;
}

function sources(load: LoadResult): Record<string, unknown> {
  const s = load.meta.sources;
  return {
    project: load.meta.projectKey,
    view: load.meta.scope === 'demo' ? 'BlastRadius practice org (items labelled blastradius-demo)' : 'open work in the project',
    jiraWorkItems: s.jira.issues,
    confluencePages: s.confluence.pages,
    teamworkGraph: s.teamworkGraph.status === 'ok' ? 'answered' : s.teamworkGraph.status === 'partial' ? `answered ${s.teamworkGraph.answered} of ${s.teamworkGraph.asked} queries` : s.teamworkGraph.status === 'skipped' ? 'not asked' : 'did not answer; teams and goal links come from Jira and the practice data only',
    people: load.meta.stats.people,
  };
}

const SEVERITY_RANK: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3 };

function topImpacts(graph: OrgGraph, result: SimulationResult, limit: number): Array<Record<string, unknown>> {
  const ranked = [...result.impacts].filter((i) => i.wave > 0).sort((a, b) => (SEVERITY_RANK[a.severity] ?? 9) - (SEVERITY_RANK[b.severity] ?? 9) || b.slipDays - a.slipDays || a.wave - b.wave);
  return ranked.slice(0, limit).map((impact: ImpactedNode) => ({
    item: nodeLabel(graph, impact.nodeId),
    type: impact.nodeKind,
    effect: impact.kind,
    severity: impact.severity,
    slipWorkingDays: impact.slipDays,
    why: impact.causalChain[impact.causalChain.length - 1]?.reason ?? '',
  }));
}

function cascadePaths(result: SimulationResult, limit: number): string[] {
  const goals = result.impacts.filter((i) => i.nodeKind === 'goal' || i.nodeKind === 'epic').sort((a, b) => b.slipDays - a.slipDays || b.causalChain.length - a.causalChain.length);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const impact of goals) {
    const path = impact.causalChain.map((step) => step.reason).join(' -> ');
    if (!path || seen.has(path)) continue;
    seen.add(path);
    out.push(path.slice(0, 700));
    if (out.length >= limit) break;
  }
  return out;
}

const fail = (error: string, hint?: string): Record<string, unknown> => ({ ok: false, error, ...(hint ? { hint } : {}) });

async function guarded(name: string, run: () => Promise<Record<string, unknown>>): Promise<Record<string, unknown>> {
  try {
    return await run();
  } catch (error) {
    console.error(`action ${name} failed: ${String((error as { stack?: unknown })?.stack ?? error).slice(0, 1500)}`);
    return fail('BlastRadius hit an unexpected problem and changed nothing.', 'Tell the user it failed and suggest opening BlastRadius Studio in the Jira project.');
  }
}

// ---------------------------------------------------------------------------
// simulate-shock (read only)
// ---------------------------------------------------------------------------

export async function simulateShock(payload: Payload, context: ActionContext): Promise<Record<string, unknown>> {
  return guarded('simulate-shock', async () => {
    const ctx = await actionCtx(payload, context);
    if ('error' in ctx) return fail(ctx.error);
    const project = await projectFor(payload, ctx);
    if (typeof project !== 'string') return fail(project.error, project.hint);

    const load = await loadOrgGraph({ projectKey: project, cloudId: ctx.cloudId, siteUrl: ctx.siteUrl, graphBudgetMs: 5000 });
    if (load.graph.nodes.length === 0) {
      return fail(`No open work was found in ${project}.`, 'Suggest opening BlastRadius Studio in the project and using "Seed Demo Org" to load practice data, or checking the project key.');
    }
    const resolved = resolveShock(load.graph, load.people, PERSONA_NAMES, { shockType: str(payload.shockType), target: str(payload.target), magnitude: toNumber(payload.magnitude) });
    if (resolved.status !== 'ok') return { ok: false, needsClarification: true, question: resolved.message, options: resolved.options, dataSources: sources(load) };

    const result = simulate(load.graph, [resolved.shock], { monteCarlo: { runs: 200, seed: 7 } });
    const scenarioId = newId('sc');
    await store.setScenario({
      id: scenarioId,
      name: resolved.text,
      projectKey: project,
      shocks: result.shocks,
      createdBy: ctx.accountId,
      createdAt: new Date().toISOString(),
      summary: { baseline: result.baseline.metrics, shocked: result.shocked.metrics },
      origin: 'rovo',
    });
    await store.setLast(ctx.accountId, project);

    const before = result.baseline.metrics;
    const after = result.shocked.metrics;
    const name = (ids: string[]): string[] => ids.slice(0, 10).map((id) => nodeLabel(load.graph, id));
    return {
      ok: true,
      scenarioId,
      shock: resolved.text,
      shipConfidence: { before: before.shipConfidence, after: after.shipConfidence },
      blockedWorkItems: { before: before.blockedItems, after: after.blockedItems, items: name(result.shocked.blockedItemIds.filter((id) => !result.baseline.blockedItemIds.includes(id))) },
      workItemsWithNoOwner: { before: before.orphanedItems, after: after.orphanedItems, items: name(result.shocked.orphanedItemIds.filter((id) => !result.baseline.orphanedItemIds.includes(id))) },
      orphanedPages: { before: before.orphanedDocs, after: after.orphanedDocs, pages: name(result.shocked.orphanedDocIds.filter((id) => !result.baseline.orphanedDocIds.includes(id))) },
      projectedSlipWorkingDays: { before: before.projectedSlipDays, after: after.projectedSlipDays },
      goalsAtRisk: { before: before.atRiskGoals, after: after.atRiskGoals, goals: result.shocked.goals.filter((g) => g.slipDays > 0).map((g) => `${nodeLabel(load.graph, g.goalId)}: ${g.slipDays} working days late, now ${g.projectedFinishDate}`) },
      singlePointsOfFailure: { before: before.spofCount, after: after.spofCount },
      monteCarlo: result.monteCarlo ? { runs: result.monteCarlo.runs, slipP50: result.monteCarlo.overall.shocked.p50, slipP80: result.monteCarlo.overall.shocked.p80, slipP95: result.monteCarlo.overall.shocked.p95, chanceOfMissingACommitment: result.monteCarlo.overall.shocked.missProbability } : null,
      impactedCount: result.impacts.length,
      mostDamagingCascadePaths: cascadePaths(result, 3),
      topImpacts: topImpacts(load.graph, result, 8),
      dataSources: sources(load),
      warnings: [...load.warnings, ...result.warnings].slice(0, 5),
      next: 'Call propose-rebalance-plan with this scenarioId to get a rescue plan.',
    };
  });
}

// ---------------------------------------------------------------------------
// propose-rebalance-plan (read only: saves the plan in app storage, changes nothing in Jira or Confluence)
// ---------------------------------------------------------------------------

function planRows(record: PlanRecord): Record<string, unknown> {
  const who = (id: string | null | undefined): string => (id ? (record.names[id]?.label ?? 'unknown') : 'nobody');
  const what = (id: string): string => {
    const n = record.names[id];
    return n ? (n.key ? `${n.key} ${n.label}` : n.label) : id;
  };
  const reassignments: Array<Record<string, unknown>> = [];
  const handoverTasks: Array<Record<string, unknown>> = [];
  const pageHandoffs: Array<Record<string, unknown>> = [];
  for (const action of record.actions as PlanAction[]) {
    if (action.type === 'reassign_issue') {
      reassignments.push({
        workItem: what(action.issueId),
        currentOwner: who(action.fromPersonId),
        proposedOwner: who(action.toPersonId),
        change: action.role === 'owner' ? 'new accountable owner' : 'reassign',
        evidence: action.candidate.rationale,
        score: action.candidate.score,
        effortDays: `${action.effortDaysBefore} -> ${action.effortDaysAfter} with ramp-up`,
        ...(action.overloadsAssignee ? { caution: 'takes the new owner over capacity' } : {}),
        ...(record.names[action.toPersonId]?.accountId ? {} : { note: 'practice-only person with no Jira account; Jira will not be changed for this row' }),
      });
    } else if (action.type === 'split_task') {
      reassignments.push({ workItem: what(action.issueId), currentOwner: who(action.fromPersonId), proposedOwner: action.parts.map((p) => `${who(p.personId)} (${p.effortDays}d)`).join(' + '), change: 'split between two people', evidence: action.summary });
    } else if (action.type === 'create_handover_task') {
      handoverTasks.push({ task: action.title, supports: what(action.linkedIssueId), assignee: who(action.assigneeId), estimateDays: action.estimateDays });
    } else {
      pageHandoffs.push({ page: what(action.docId), from: who(action.fromPersonId), to: who(action.toPersonId), evidence: action.candidate.rationale });
    }
  }
  const r = record.recovery;
  return {
    reassignments: reassignments.slice(0, 20),
    ...(reassignments.length > 20 ? { moreReassignments: reassignments.length - 20 } : {}),
    handoverTasks: handoverTasks.slice(0, 20),
    pageHandoffs: pageHandoffs.slice(0, 10),
    predictedRecovery: {
      shipConfidence: { before: r.shipConfidence.baseline, afterShock: r.shipConfidence.shocked, withPlan: r.shipConfidence.healed },
      projectedSlipWorkingDays: { before: r.projectedSlipDays.baseline, afterShock: r.projectedSlipDays.shocked, withPlan: r.projectedSlipDays.healed },
      shareOfLostConfidenceRecovered: r.confidenceRecovered,
    },
    notFixedByThisPlan: record.unresolved.slice(0, 8).map((u) => `${what(u.nodeId)}: ${u.reason}`),
    caveats: record.notes.slice(0, 6),
  };
}

export async function proposeRebalancePlan(payload: Payload, context: ActionContext): Promise<Record<string, unknown>> {
  return guarded('propose-rebalance-plan', async () => {
    const ctx = await actionCtx(payload, context);
    if ('error' in ctx) return fail(ctx.error);
    const scenarioId = str(payload.scenarioId);
    const scenario = scenarioId ? await store.getScenario(scenarioId) : null;
    if (!scenario) return fail(`Scenario "${scenarioId || '(none)'}" was not found.`, 'Run simulate-shock first and pass the scenarioId it returns.');
    const max = toNumber(payload.maxReassignments);
    const created = await createPlan(ctx, { projectKey: scenario.projectKey, shocks: scenario.shocks, scenarioId, maxReassignments: max !== null && max >= 0 ? Math.floor(max) : null, title: scenario.name, graphBudgetMs: 4000 });
    if (created.run.result.shocks.length === 0) return fail('The scenario no longer matches the project (its person, work item or team is gone).', 'Run simulate-shock again.');
    return {
      ok: true,
      planId: created.record.id,
      scenarioId,
      scenario: created.record.title,
      project: scenario.projectKey,
      ...planRows(created.record),
      dataSources: sources(created.run.load),
      warnings: created.run.load.warnings.slice(0, 4),
      nothingChangedYet: true,
      next: 'Show this plan to the user. Only after an explicit yes, call apply-reassignments, create-handover-tasks or publish-recovery-brief with this planId.',
    };
  });
}

// ---------------------------------------------------------------------------
// The three write actions. Rovo asks the user to confirm each before it runs.
// ---------------------------------------------------------------------------

function writeSummary(result: WriteBackResult | { error: string }, record: PlanRecord | null): Record<string, unknown> {
  if ('error' in result) return fail(result.error, 'Call propose-rebalance-plan again to get a fresh plan id.');
  return {
    ok: result.failed === 0,
    planId: result.planId,
    scenario: record?.title ?? null,
    status: result.status === 'partial' ? 'Ran out of time part-way; call the same action again to finish the rest.' : result.status === 'nothing_to_do' ? 'This plan has nothing of this kind to do.' : 'Finished.',
    done: result.done,
    alreadyDoneEarlier: result.alreadyDone,
    skipped: result.skipped,
    failed: result.failed,
    items: result.items.slice(0, 25).map((item) => ({ item: item.item, outcome: item.outcome, detail: item.detail, ...(item.url ? { link: item.url } : {}) })),
  };
}

async function planFor(payload: Payload): Promise<PlanRecord | { error: string }> {
  const planId = str(payload.planId);
  const plan = planId ? await store.getPlan(planId) : null;
  if (!plan) return { error: `Plan "${planId || '(none)'}" was not found.` };
  return plan;
}

export async function applyReassignments(payload: Payload, context: ActionContext): Promise<Record<string, unknown>> {
  return guarded('apply-reassignments', async () => {
    const ctx = await actionCtx(payload, context);
    if ('error' in ctx) return fail(ctx.error);
    const plan = await planFor(payload);
    if ('error' in plan) return fail(plan.error, 'Call propose-rebalance-plan first and use the planId it returns.');
    return writeSummary(await writeReassignments(ctx, plan.id), plan);
  });
}

export async function createHandoverTasks(payload: Payload, context: ActionContext): Promise<Record<string, unknown>> {
  return guarded('create-handover-tasks', async () => {
    const ctx = await actionCtx(payload, context);
    if ('error' in ctx) return fail(ctx.error);
    const plan = await planFor(payload);
    if ('error' in plan) return fail(plan.error, 'Call propose-rebalance-plan first and use the planId it returns.');
    return writeSummary(await writeHandoverTasks(ctx, plan.id), plan);
  });
}

export async function publishRecoveryBrief(payload: Payload, context: ActionContext): Promise<Record<string, unknown>> {
  return guarded('publish-recovery-brief', async () => {
    const ctx = await actionCtx(payload, context);
    if ('error' in ctx) return fail(ctx.error);
    const plan = await planFor(payload);
    if ('error' in plan) return fail(plan.error, 'Call propose-rebalance-plan first and use the planId it returns.');
    const spaceKey = str(payload.spaceKey).toUpperCase();
    return writeSummary(await writeBrief(ctx, plan.id, spaceKey || null), plan);
  });
}

