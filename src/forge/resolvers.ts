/**
 * Resolver functions for the Custom UI (project page, issue panel, macro).
 * The client contract is documented in CONTRACT.md next to this file.
 *
 * Every function answers `{ ok: true, data }` or `{ ok: false, error }`. None
 * of them throws to the UI: a sparse site, a missing product or a flaky
 * Teamwork Graph produces a partial answer with `warnings`.
 */

import Resolver from '@forge/resolver';
import { simulate } from '../engine';
import type { Shock } from '../engine/types';
import { ctxFromResolver } from './context';
import type { Ctx } from './context';
import { confluence, jira } from './http';
import { isProjectKey, loadOrgGraph } from './ingest/load';
import type { LoadScope } from './ingest/load';
import { createPlan } from './plans';
import { resetDemoData, seedDemoOrg } from './seed/seed';
import { newId, store } from './store';
import type { ScenarioRecord } from './store';
import { applyReassignments, createHandoverTasks, publishRecoveryBrief } from './writeback';

export interface Ok<T> {
  ok: true;
  data: T;
}
export interface Fail {
  ok: false;
  error: { code: string; message: string };
}
type Reply<T> = Ok<T> | Fail;

const ok = <T>(data: T): Ok<T> => ({ ok: true, data });
const fail = (code: string, message: string): Fail => ({ ok: false, error: { code, message } });

type Req = { payload?: Record<string, unknown> | null; context?: unknown };
type FullCtx = ReturnType<typeof ctxFromResolver>;

const str = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');
const scopeOf = (value: unknown): LoadScope => (value === 'demo' || value === 'project' ? value : 'auto');

function shocksOf(value: unknown): Shock[] {
  if (!Array.isArray(value)) return [];
  return value.filter((s): s is Shock => !!s && typeof s === 'object' && typeof (s as { type?: unknown }).type === 'string').slice(0, 10);
}

/** The project to work on: the payload's, else the one the module is opened in, else the user's last one. */
async function projectOf(payload: Record<string, unknown>, ctx: FullCtx): Promise<string | null> {
  const asked = str(payload.projectKey).toUpperCase();
  if (isProjectKey(asked)) return asked;
  if (isProjectKey(ctx.projectKey)) return ctx.projectKey;
  if (ctx.issueKey && isProjectKey(ctx.issueKey.split('-')[0])) return ctx.issueKey.split('-')[0] as string;
  const last = ctx.accountId ? await store.getLast(ctx.accountId) : null;
  return last && isProjectKey(last.projectKey) ? last.projectKey : null;
}

const NO_PROJECT = fail('NO_PROJECT', 'BlastRadius needs a Jira project. Open it from a Jira project, or pass projectKey.');

function define<T>(resolver: Resolver, name: string, run: (payload: Record<string, unknown>, ctx: FullCtx) => Promise<Reply<T>>): void {
  resolver.define(name, async (req: Req) => {
    const started = Date.now();
    try {
      const ctx = ctxFromResolver(req.context);
      if (!ctx.accountId) return fail('NOT_SIGNED_IN', 'BlastRadius needs a signed-in Atlassian user.');
      const reply = await run((req.payload ?? {}) as Record<string, unknown>, ctx);
      console.log(`resolver ${name} ${reply.ok ? 'ok' : `failed ${reply.error.code}`} in ${Date.now() - started}ms`);
      return reply;
    } catch (error) {
      console.error(`resolver ${name} threw: ${String((error as { stack?: unknown })?.stack ?? error).slice(0, 1500)}`);
      return fail('UNEXPECTED', 'Something went wrong inside BlastRadius. Nothing was changed. Try again.');
    }
  });
}

export function buildResolver(): Resolver {
  const resolver = new Resolver();

  define(resolver, 'getContext', async (payload, ctx) => {
    const projectKey = await projectOf(payload, ctx);
    const [me, seed, settings] = await Promise.all([jira<{ displayName?: string }>('GET', '/rest/api/3/myself'), projectKey ? store.getSeed(projectKey) : Promise.resolve(null), store.getSettings()]);
    if (projectKey && ctx.accountId) await store.setLast(ctx.accountId, projectKey);
    return ok({
      accountId: ctx.accountId,
      displayName: me.body?.displayName ?? null,
      cloudId: ctx.cloudId,
      siteUrl: ctx.siteUrl,
      moduleKey: ctx.moduleKey,
      extensionType: ctx.extensionType,
      projectKey,
      issueKey: ctx.issueKey,
      settings,
      demo: seed
        ? { seeded: true, status: seed.status, seededAt: seed.seededAt, spaceKey: seed.spaceKey, cast: seed.personas.map((p) => ({ persona: p.name, role: p.role, playedBy: p.mappedName })) }
        : { seeded: false, status: null, seededAt: null, spaceKey: null, cast: [] },
      rovo: { agentKey: 'rebalance-agent', agentName: 'Rebalance' },
    });
  });

  define(resolver, 'loadGraph', async (payload, ctx) => {
    const projectKey = await projectOf(payload, ctx);
    if (!projectKey) return NO_PROJECT;
    const load = await loadOrgGraph({ projectKey, cloudId: ctx.cloudId, siteUrl: ctx.siteUrl, scope: scopeOf(payload.scope), graphBudgetMs: payload.skipTeamworkGraph === true ? 0 : 6000 });
    await store.setLast(ctx.accountId, projectKey);
    return ok(load);
  });

  define(resolver, 'listSpaces', async () => {
    const res = await confluence<{ results?: Array<{ id?: string; key?: string; name?: string; type?: string }> }>('GET', '/wiki/api/v2/spaces?limit=100');
    const spaces: Array<{ id: string; key: string; name: string; type: string | null }> = [];
    for (const s of res.ok ? (res.body?.results ?? []) : []) if (s.id && s.key) spaces.push({ id: s.id, key: s.key, name: s.name ?? s.key, type: s.type ?? null });
    return ok({ available: res.ok, spaces, message: res.ok ? null : 'Confluence is not reachable from this app. Ask an admin to connect Confluence to BlastRadius.' });
  });

  define(resolver, 'saveSettings', async (payload) => {
    const spaceKey = str(payload.spaceKey).toUpperCase() || null;
    const settings = { ...(await store.getSettings()), spaceKey };
    return (await store.setSettings(settings)) ? ok(settings) : fail('STORAGE', 'The setting could not be saved.');
  });

  // --- Scenarios -------------------------------------------------------------
  define(resolver, 'listScenarios', async (payload, ctx) => {
    const projectKey = await projectOf(payload, ctx);
    const all = await store.listScenarios();
    const mine = all.filter((s) => payload.allProjects === true || !projectKey || s.projectKey === projectKey).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return ok({ scenarios: mine });
  });

  define(resolver, 'saveScenario', async (payload, ctx) => {
    const projectKey = await projectOf(payload, ctx);
    if (!projectKey) return NO_PROJECT;
    const shocks = shocksOf(payload.shocks);
    if (shocks.length === 0) return fail('NO_SHOCKS', 'A scenario needs at least one shock.');
    const id = str(payload.id) || newId('sc');
    const existing = str(payload.id) ? await store.getScenario(id) : null;
    const summary = payload.summary && typeof payload.summary === 'object' ? (payload.summary as ScenarioRecord['summary']) : (existing?.summary ?? null);
    const approvedActionIds = Array.isArray(payload.approvedActionIds)
      ? payload.approvedActionIds.filter((x): x is string => typeof x === 'string')
      : payload.approvedActionIds === null
        ? null
        : (existing?.approvedActionIds ?? null);
    const record: ScenarioRecord = {
      id,
      name: str(payload.name).slice(0, 120) || existing?.name || 'Untitled scenario',
      projectKey,
      shocks,
      createdBy: existing?.createdBy ?? ctx.accountId,
      createdAt: existing?.createdAt ?? new Date().toISOString(),
      approvedActionIds,
      summary,
      referenceDate: str(payload.referenceDate) || existing?.referenceDate || null,
      graphName: str(payload.graphName) || existing?.graphName || null,
      graphOrigin: str(payload.graphOrigin) || existing?.graphOrigin || null,
      origin: existing?.origin ?? 'studio',
    };
    return (await store.setScenario(record)) ? ok({ scenario: record }) : fail('STORAGE', 'The scenario could not be saved.');
  });

  define(resolver, 'deleteScenario', async (payload) => {
    const id = str(payload.id);
    if (!id) return fail('NO_ID', 'Which scenario?');
    await store.deleteScenario(id);
    return ok({ deleted: id });
  });

  // --- Practice data ---------------------------------------------------------
  define(resolver, 'seedDemoOrg', async (payload, ctx) => {
    const projectKey = await projectOf(payload, ctx);
    if (!projectKey) return NO_PROJECT;
    return ok(await seedDemoOrg(ctx as Ctx, { projectKey, spaceKey: str(payload.spaceKey).toUpperCase() || null }));
  });

  define(resolver, 'resetDemoData', async (payload, ctx) => {
    const projectKey = await projectOf(payload, ctx);
    if (!projectKey) return NO_PROJECT;
    return ok(await resetDemoData(ctx as Ctx, { projectKey }));
  });

  // --- Simulation and plans (the UI can also run the engine itself on `loadGraph`'s graph) ---
  define(resolver, 'simulate', async (payload, ctx) => {
    const projectKey = await projectOf(payload, ctx);
    if (!projectKey) return NO_PROJECT;
    const load = await loadOrgGraph({ projectKey, cloudId: ctx.cloudId, siteUrl: ctx.siteUrl, scope: scopeOf(payload.scope), graphBudgetMs: 4000 });
    const mc = payload.monteCarlo && typeof payload.monteCarlo === 'object' ? (payload.monteCarlo as { runs?: number; seed?: number | string }) : null;
    const result = simulate(load.graph, shocksOf(payload.shocks), { monteCarlo: mc ? { runs: Math.min(1000, Math.max(1, Number(mc.runs) || 300)), seed: mc.seed ?? 7 } : false });
    return ok({ result, warnings: load.warnings, meta: load.meta });
  });

  define(resolver, 'proposePlan', async (payload, ctx) => {
    const projectKey = await projectOf(payload, ctx);
    if (!projectKey) return NO_PROJECT;
    const shocks = shocksOf(payload.shocks);
    if (shocks.length === 0) return fail('NO_SHOCKS', 'A plan needs at least one shock.');
    const max = typeof payload.maxReassignments === 'number' && payload.maxReassignments >= 0 ? Math.floor(payload.maxReassignments) : null;
    const created = await createPlan(ctx as Ctx, { projectKey, shocks, scenarioId: str(payload.scenarioId) || null, scope: scopeOf(payload.scope), maxReassignments: max, title: str(payload.title) || null, graphBudgetMs: 3000 });
    if (created.run.result.shocks.length === 0) return fail('STALE_SHOCKS', 'None of the shocks match the project any more. Reload and try again.');
    return ok({
      planId: created.record.id,
      title: created.record.title,
      demo: created.record.demo,
      plan: created.plan,
      names: created.record.names,
      truncated: created.truncated,
      simulation: { shocks: created.run.result.shocks, diff: created.run.result.diff, warnings: created.run.result.warnings },
      warnings: created.run.load.warnings,
      meta: created.run.load.meta,
    });
  });

  define(resolver, 'getPlan', async (payload) => {
    const plan = await store.getPlan(str(payload.planId));
    return plan ? ok({ plan }) : fail('NO_PLAN', 'That plan was not found. Propose it again.');
  });

  define(resolver, 'applyPlan', async (payload, ctx) => {
    const planId = str(payload.planId);
    const step = str(payload.step);
    if (!planId) return fail('NO_PLAN', 'Which plan?');
    const only = Array.isArray(payload.actionIds) ? payload.actionIds.filter((id): id is string => typeof id === 'string') : null;
    const result =
      step === 'reassign'
        ? await applyReassignments(ctx as Ctx, planId, only)
        : step === 'handover'
          ? await createHandoverTasks(ctx as Ctx, planId, only)
          : step === 'brief'
            ? await publishRecoveryBrief(ctx as Ctx, planId, str(payload.spaceKey).toUpperCase() || null)
            : { error: 'Unknown step. Use "reassign", "handover" or "brief".' };
    if ('error' in result) return fail('APPLY_FAILED', result.error);
    return ok(result);
  });

  return resolver;
}
