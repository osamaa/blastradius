/**
 * Forge data source: resolver calls through `invoke` from `@forge/bridge`.
 *
 * This file is only ever loaded with a dynamic import after `isForge()` said
 * yes, because `@forge/bridge` throws at import time outside a Forge iframe.
 * It speaks the exact wire contract implemented by `src/forge/resolvers.ts`
 * (documented in `src/forge/CONTRACT.md` and `static/app/data/CONTRACT.md`).
 */

import type { DemoPreset } from '../../../src/data/demo-org';
import type { Metrics, OrgGraph, PlanAction, RescuePlan, Shock } from '../../../src/engine';
import { enrichThroughBridge } from './bridge-graph';
import { todayIso } from './detect';
import type {
  AppContext,
  ApplyPlanContext,
  ApplyResult,
  BlastRadiusData,
  BridgeGraphRequest,
  DocHandoffItem,
  GraphEnvelope,
  GraphOrigin,
  GraphScope,
  HandoverTaskItem,
  ReassignItem,
  RebalanceAsk,
  RebalanceOutcome,
  RecoveryBrief,
  ResetResult,
  SavedScenario,
  ScenarioInput,
  SeedResult,
  Surface,
  TeamworkGraphStatus,
} from './types';

/** Resolver function names implemented by `src/forge/resolvers.ts`. */
export const RESOLVERS = {
  getContext: 'getContext',
  loadGraph: 'loadGraph',
  listScenarios: 'listScenarios',
  saveScenario: 'saveScenario',
  deleteScenario: 'deleteScenario',
  seedDemoOrg: 'seedDemoOrg',
  resetDemoData: 'resetDemoData',
  proposePlan: 'proposePlan',
  applyPlan: 'applyPlan',
} as const;

/** The Rovo agent this app ships (manifest.yml: rovo:agent). */
export const REBALANCE_AGENT = { agentKey: 'rebalance-agent', agentName: 'Rebalance' } as const;
/** The Studio's module key (manifest.yml: jira:projectPage). */
export const STUDIO_MODULE_KEY = 'blastradius-studio';

/** A resolver can run for 25 seconds; anything slower than this is treated as lost. */
const INVOKE_TIMEOUT_MS = 30_000;
/** Maximum continuation calls when a backend mutation answers `status: 'partial'`. */
const MAX_PARTIAL_LOOPS = 4;

const Q_PAGE_CONTRIBUTORS = `query blastradius_pageContributors($id: ID!) {
  confluencePageContributors(id: $id, first: 25) {
    edges { node { __typename ... on AtlassianUser { id accountId name } } }
  }
}`;

const Q_WORKITEM_GOALS = `query blastradius_workItemGoals($id: ID!) {
  jiraWorkItemGoals(id: $id, first: 25) {
    edges { node { __typename ... on AtlassianGoal { id key name url dueDateEndedAt owner { name } } } }
  }
}`;

type Bridge = typeof import('@forge/bridge');

let bridgePromise: Promise<Bridge> | null = null;
function loadBridge(): Promise<Bridge> {
  bridgePromise ??= import('@forge/bridge').then((mod) => {
    const candidate = mod as Bridge & { default?: Bridge };
    return typeof candidate.invoke === 'function' ? candidate : (candidate.default ?? candidate);
  });
  return bridgePromise;
}

export class DataError extends Error {
  constructor(
    message: string,
    readonly code: 'timeout' | 'resolver' | 'shape',
  ) {
    super(message);
    this.name = 'DataError';
  }
}

function messageOf(error: unknown): string {
  if (error instanceof Error && error.message) return error.message.trim().split('\n')[0] ?? 'Unknown error';
  return typeof error === 'string' && error ? error : 'Unknown error';
}

type ResolverReply<T> = { ok: true; data: T } | { ok: false; error?: { code?: string; message?: string } };

/**
 * Call a Forge resolver and unwrap the `{ ok: true, data } | { ok: false, error }`
 * envelope from `src/forge/resolvers.ts`.
 */
async function call<T>(name: string, payload: Record<string, unknown>): Promise<T> {
  const { invoke } = await loadBridge();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new DataError(`"${name}" did not answer within ${INVOKE_TIMEOUT_MS / 1000} seconds.`, 'timeout')), INVOKE_TIMEOUT_MS);
  });
  try {
    const raw = (await Promise.race([invoke(name, payload), timeout])) as ResolverReply<T> | T;
    if (raw && typeof raw === 'object' && 'ok' in raw) {
      const reply = raw as ResolverReply<T>;
      if (reply.ok === true) return reply.data;
      const msg = typeof reply.error?.message === 'string' && reply.error.message ? reply.error.message : `"${name}" failed.`;
      throw new DataError(msg, 'resolver');
    }
    return raw as T;
  } catch (error) {
    if (error instanceof DataError) throw error;
    throw new DataError(messageOf(error), 'resolver');
  } finally {
    clearTimeout(timer);
  }
}

interface BackendContextData {
  accountId?: string;
  cloudId?: string;
  siteUrl?: string;
  projectKey?: string | null;
  issueKey?: string | null;
  demo?: { seeded?: boolean; status?: string | null; seededAt?: string | null; spaceKey?: string | null };
  rovo?: { agentKey?: string; agentName?: string };
}

interface BackendLoadGraphData {
  graph?: OrgGraph;
  warnings?: string[];
  presets?: DemoPreset[];
  meta?: {
    projectKey?: string;
    projectName?: string | null;
    scope?: 'demo' | 'project';
    referenceDate?: string;
    loadedAt?: string;
    sources?: {
      jira?: { ok?: boolean; issues?: number; truncated?: boolean };
      confluence?: { ok?: boolean; pages?: number };
      teamworkGraph?: { status?: 'ok' | 'partial' | 'unavailable' | 'skipped'; asked?: number; answered?: number };
    };
    demo?: { seeded?: boolean; status?: string | null };
  };
}

interface BackendScenarioRecord {
  id: string;
  name: string;
  projectKey: string;
  shocks: Shock[];
  createdAt: string;
  approvedActionIds?: string[] | null;
  summary?: { baseline: Metrics; shocked: Metrics; healed?: Metrics | null } | null;
  referenceDate?: string | null;
  graphName?: string | null;
  graphOrigin?: string | null;
  origin?: 'studio' | 'rovo';
}

interface BackendSeedData {
  status: 'ready' | 'partial' | 'blocked' | 'already_seeded';
  projectKey: string;
  spaceKey: string | null;
  message: string;
  counts?: { epics?: number; issues?: number; links?: number; pages?: number };
}

interface BackendResetData {
  status: 'done' | 'partial' | 'nothing_to_reset';
  projectKey: string;
  message: string;
  deleted?: { issues?: number; pages?: number };
}

interface BackendProposePlanData {
  planId: string;
  title: string;
  plan: RescuePlan;
}

interface BackendApplyPlanData {
  planId: string;
  step: 'reassign' | 'handover' | 'brief';
  status: 'complete' | 'partial' | 'nothing_to_do';
  done: number;
  alreadyDone: number;
  skipped: number;
  failed: number;
  items: Array<{
    actionId: string;
    item: string;
    ok: boolean;
    outcome: 'done' | 'already_done' | 'skipped' | 'failed';
    detail: string;
    key?: string | null;
    url?: string | null;
    at: string;
  }>;
}

const ZERO_METRICS: Metrics = {
  shipConfidence: 0,
  blockedItems: 0,
  orphanedItems: 0,
  orphanedDocs: 0,
  projectedSlipDays: 0,
  spofCount: 0,
  atRiskGoals: 0,
  divergentDocs: 0,
};

const ORIGINS: readonly GraphOrigin[] = ['live', 'demo-seeded', 'demo-local', 'fallback'];

function mapTwgStatus(status: string | undefined): TeamworkGraphStatus {
  if (status === 'ok' || status === 'partial' || status === 'unavailable') return status;
  if (status === 'skipped') return 'not-requested';
  return 'not-requested';
}

function buildBridgeFallbackRequests(graph: OrgGraph, cloudId: string | null): BridgeGraphRequest[] {
  if (!cloudId) return [];
  const requests: BridgeGraphRequest[] = [];
  // Teams (`teamsV2`) return 403 over the bridge (docs/PLATFORM_NOTES.md section 2), so only
  // enrich page contributors and epic goals here.
  for (const node of graph.nodes) {
    if (requests.length >= 10) break;
    if (node.kind === 'doc' && /^doc:\d+$/.test(node.id)) {
      const pageId = node.id.slice('doc:'.length);
      requests.push({
        id: `bridge:${node.id}`,
        map: 'page-contributors',
        subjectNodeId: node.id,
        query: Q_PAGE_CONTRIBUTORS,
        variables: { id: `ari:cloud:confluence:${cloudId}:page/${pageId}` },
      });
    } else if (node.kind === 'epic' && /^epic:\d+$/.test(node.id)) {
      const issueId = node.id.slice('epic:'.length);
      requests.push({
        id: `bridge:${node.id}`,
        map: 'workitem-goals',
        subjectNodeId: node.id,
        query: Q_WORKITEM_GOALS,
        variables: { id: `ari:cloud:jira:${cloudId}:issue/${issueId}` },
      });
    }
  }
  return requests;
}

function readLoadGraph(raw: BackendLoadGraphData, cloudId: string | null): GraphEnvelope {
  const graph = raw?.graph;
  if (!graph || typeof graph !== 'object' || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) {
    throw new DataError('The backend answered without a graph.', 'shape');
  }
  const meta = raw.meta;
  const twgStatus = mapTwgStatus(meta?.sources?.teamworkGraph?.status);
  const warnings = Array.isArray(raw.warnings) ? raw.warnings.filter((w): w is string => typeof w === 'string') : [];
  const partial =
    meta?.sources?.jira?.ok === false ||
    meta?.sources?.confluence?.ok === false ||
    twgStatus === 'partial' ||
    twgStatus === 'unavailable';

  const cleanGraph: OrgGraph = {
    schemaVersion: 1,
    referenceDate: typeof graph.referenceDate === 'string' ? graph.referenceDate : (meta?.referenceDate ?? todayIso()),
    name: typeof graph.name === 'string' ? graph.name : (meta?.projectName ?? null),
    nodes: graph.nodes.filter((n) => n && typeof n === 'object' && typeof n.id === 'string'),
    edges: graph.edges.filter((e) => e && typeof e === 'object' && typeof e.id === 'string'),
  };

  const bridgeRequests = twgStatus === 'unavailable' || twgStatus === 'partial' ? buildBridgeFallbackRequests(cleanGraph, cloudId) : null;

  return {
    graph: cleanGraph,
    presets: Array.isArray(raw.presets) ? raw.presets : null,
    provenance: {
      origin: meta?.scope === 'demo' ? 'demo-seeded' : 'live',
      readVia: 'resolver',
      fetchedAt: typeof meta?.loadedAt === 'string' ? meta.loadedAt : new Date().toISOString(),
      teamworkGraph: twgStatus,
      notes: warnings,
      partial,
    },
    bridgeRequests: bridgeRequests && bridgeRequests.length > 0 ? bridgeRequests : null,
  };
}

function toSavedScenario(record: BackendScenarioRecord): SavedScenario {
  const baseline = record.summary?.baseline ?? ZERO_METRICS;
  const shocked = record.summary?.shocked ?? baseline;
  const healed = record.summary?.healed ?? null;
  const origin: GraphOrigin = ORIGINS.includes(record.graphOrigin as GraphOrigin) ? (record.graphOrigin as GraphOrigin) : 'live';
  return {
    id: record.id,
    name: record.name,
    shocks: Array.isArray(record.shocks) ? record.shocks : [],
    approvedActionIds: Array.isArray(record.approvedActionIds) ? record.approvedActionIds : null,
    summary: { baseline, shocked, healed },
    referenceDate: record.referenceDate ?? record.createdAt.slice(0, 10),
    graphName: record.graphName ?? (record.projectKey ? `Project ${record.projectKey}` : null),
    origin,
    projectKey: record.projectKey ?? null,
    createdAt: record.createdAt,
  };
}

function actionTargetKey(action: PlanAction): string {
  switch (action.type) {
    case 'reassign_issue':
      return `reassign:${action.issueId}:${action.role}`;
    case 'split_task':
      return `split:${action.issueId}`;
    case 'doc_handoff':
      return `doc:${action.docId}`;
    case 'create_handover_task':
      return `handover:${action.linkedIssueId}:${action.assigneeId}`;
  }
}

function mapApplyResponse(res: BackendApplyPlanData, stepLabel: string): ApplyResult {
  const items = (res.items ?? []).map((item) => ({
    actionId: item.actionId ?? null,
    title: item.item || 'Item',
    status: item.outcome === 'done' || item.outcome === 'already_done' ? ('done' as const) : item.outcome === 'skipped' ? ('skipped' as const) : ('failed' as const),
    detail: item.detail || null,
    url: item.url ?? null,
    key: item.key ?? null,
  }));
  const doneCount = res.done + res.alreadyDone;
  const summary =
    res.status === 'nothing_to_do'
      ? `Nothing to apply for ${stepLabel}.`
      : res.failed > 0
        ? `${doneCount} completed, ${res.skipped} skipped, ${res.failed} failed.`
        : res.skipped > 0
          ? `${doneCount} completed, ${res.skipped} skipped.`
          : `${doneCount} ${doneCount === 1 ? 'change' : 'changes'} applied.`;
  return {
    ok: res.failed === 0,
    simulated: false,
    summary,
    items,
  };
}

interface HostContext {
  projectKey: string | null;
  issueKey: string | null;
  contentId: string | null;
  cloudId: string | null;
  timeZone: string | null;
}

interface CachedServerPlan {
  planId: string;
  actions: PlanAction[];
}

export class ForgeData implements BlastRadiusData {
  readonly mode = 'forge' as const;
  private host: Promise<HostContext> | null = null;
  private resolvedCloudId: string | null = null;
  private resolvedProjectKey: string | null = null;
  private planCache = new Map<string, CachedServerPlan>();

  async initTheme(): Promise<void> {
    try {
      const { view } = await loadBridge();
      await view.theme.enable();
    } catch {
      // Theming is cosmetic; the fallback palette applies.
    }
  }

  private hostContext(): Promise<HostContext> {
    this.host ??= (async (): Promise<HostContext> => {
      try {
        const { view } = await loadBridge();
        const context = await view.getContext();
        const ext = (context.extension ?? {}) as Record<string, { key?: unknown; id?: unknown } | undefined>;
        const str = (value: unknown): string | null => (typeof value === 'string' && value ? value : null);
        return {
          projectKey: str(ext.project?.key),
          issueKey: str(ext.issue?.key),
          contentId: str(ext.content?.id),
          cloudId: str((context as { cloudId?: unknown }).cloudId),
          timeZone: str(context.timezone),
        };
      } catch {
        return { projectKey: null, issueKey: null, contentId: null, cloudId: null, timeZone: null };
      }
    })();
    return this.host;
  }

  /** The scope sent with every call: what the UI asked for, completed from the host context. */
  private async scopeOf(scope: GraphScope): Promise<Required<GraphScope>> {
    const host = await this.hostContext();
    return {
      projectKey: scope.projectKey ?? host.projectKey ?? this.resolvedProjectKey,
      issueKey: scope.issueKey ?? host.issueKey,
      contentId: scope.contentId ?? host.contentId,
    };
  }

  async getContext(surface: Surface): Promise<AppContext> {
    const host = await this.hostContext();
    let rovoEnabled = false;
    try {
      const { rovo } = await loadBridge();
      rovoEnabled = (await rovo.isEnabled()) === true;
    } catch {
      rovoEnabled = false;
    }
    let demoSeeded = false;
    let projectKey = host.projectKey;
    try {
      const state = await call<BackendContextData>(RESOLVERS.getContext, projectKey ? { projectKey } : {});
      demoSeeded = state?.demo?.seeded === true;
      if (!projectKey && typeof state?.projectKey === 'string' && state.projectKey) projectKey = state.projectKey;
      if (typeof state?.cloudId === 'string' && state.cloudId) this.resolvedCloudId = state.cloudId;
      if (projectKey) this.resolvedProjectKey = projectKey;
    } catch {
      // Not fatal: the graph load reports its own errors.
    }
    return {
      mode: 'forge',
      surface,
      projectKey,
      issueKey: host.issueKey,
      contentId: host.contentId,
      rovoEnabled,
      demoSeeded,
      today: todayIso(host.timeZone),
      timeZone: host.timeZone,
    };
  }

  async loadGraph(scope: GraphScope, _options?: { refresh?: boolean }): Promise<GraphEnvelope> {
    const host = await this.hostContext();
    const resolved = await this.scopeOf(scope);
    const raw = await call<BackendLoadGraphData>(RESOLVERS.loadGraph, {
      ...(resolved.projectKey ? { projectKey: resolved.projectKey } : {}),
      scope: 'auto',
    });
    if (raw.meta?.projectKey) this.resolvedProjectKey = raw.meta.projectKey;
    this.planCache.clear();
    const envelope = readLoadGraph(raw, this.resolvedCloudId ?? host.cloudId);
    if (!envelope.bridgeRequests?.length) return envelope;
    try {
      const { requestTeamworkGraph } = await loadBridge();
      return await enrichThroughBridge(envelope, (query, variables) => requestTeamworkGraph(query, variables));
    } catch {
      return { ...envelope, bridgeRequests: null };
    }
  }

  async listScenarios(scope: GraphScope): Promise<SavedScenario[]> {
    const resolved = await this.scopeOf(scope);
    const raw = await call<{ scenarios?: BackendScenarioRecord[] }>(RESOLVERS.listScenarios, resolved.projectKey ? { projectKey: resolved.projectKey } : {});
    const list = Array.isArray(raw?.scenarios) ? raw.scenarios : [];
    return list
      .filter((s) => s && typeof s.id === 'string' && Array.isArray(s.shocks))
      .map(toSavedScenario)
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
  }

  async saveScenario(input: ScenarioInput): Promise<SavedScenario> {
    const resolved = await this.scopeOf({ projectKey: input.projectKey });
    const raw = await call<{ scenario?: BackendScenarioRecord }>(RESOLVERS.saveScenario, {
      ...(resolved.projectKey ? { projectKey: resolved.projectKey } : {}),
      name: input.name,
      shocks: input.shocks,
      approvedActionIds: input.approvedActionIds,
      summary: input.summary,
      referenceDate: input.referenceDate,
      graphName: input.graphName,
      graphOrigin: input.origin,
    });
    if (!raw?.scenario || typeof raw.scenario.id !== 'string') throw new DataError('The scenario was not saved.', 'shape');
    return toSavedScenario(raw.scenario);
  }

  async deleteScenario(id: string): Promise<void> {
    await call<unknown>(RESOLVERS.deleteScenario, { id });
  }

  async seedDemoOrg(scope: GraphScope, _referenceDate: string): Promise<SeedResult> {
    const resolved = await this.scopeOf(scope);
    let last: BackendSeedData | null = null;
    for (let attempt = 0; attempt < MAX_PARTIAL_LOOPS; attempt++) {
      last = await call<BackendSeedData>(RESOLVERS.seedDemoOrg, resolved.projectKey ? { projectKey: resolved.projectKey } : {});
      if (last.status === 'blocked') throw new DataError(last.message || 'Seeding was blocked on this project.', 'resolver');
      if (last.status !== 'partial') break;
    }
    this.planCache.clear();
    return {
      label: 'blastradius-demo',
      created: {
        issues: (Number(last?.counts?.epics) || 0) + (Number(last?.counts?.issues) || 0),
        pages: Number(last?.counts?.pages) || 0,
        links: Number(last?.counts?.links) || 0,
      },
      simulated: false,
      message: last?.message || 'The demo org was created.',
    };
  }

  async resetDemoData(scope: GraphScope): Promise<ResetResult> {
    const resolved = await this.scopeOf(scope);
    let last: BackendResetData | null = null;
    let totalIssues = 0;
    let totalPages = 0;
    for (let attempt = 0; attempt < MAX_PARTIAL_LOOPS; attempt++) {
      last = await call<BackendResetData>(RESOLVERS.resetDemoData, resolved.projectKey ? { projectKey: resolved.projectKey } : {});
      totalIssues += Number(last?.deleted?.issues) || 0;
      totalPages += Number(last?.deleted?.pages) || 0;
      if (last.status !== 'partial') break;
    }
    this.planCache.clear();
    return {
      label: 'blastradius-demo',
      removed: { issues: totalIssues, pages: totalPages },
      simulated: false,
      message: last?.message || 'The demo data was removed.',
    };
  }

  private async ensureServerPlan(scope: GraphScope, planContext?: ApplyPlanContext): Promise<CachedServerPlan> {
    if (!planContext || planContext.shocks.length === 0) {
      throw new DataError('There is no active scenario to apply.', 'shape');
    }
    const resolved = await this.scopeOf(scope);
    const cacheKey = `${resolved.projectKey ?? ''}:${JSON.stringify(planContext.shocks)}`;
    const cached = this.planCache.get(cacheKey);
    if (cached) return cached;
    const created = await call<BackendProposePlanData>(RESOLVERS.proposePlan, {
      ...(resolved.projectKey ? { projectKey: resolved.projectKey } : {}),
      shocks: planContext.shocks,
      scope: 'auto',
      title: planContext.scenarioName,
    });
    const entry: CachedServerPlan = { planId: created.planId, actions: created.plan?.actions ?? [] };
    this.planCache.set(cacheKey, entry);
    return entry;
  }

  private async runApplyStep(
    scope: GraphScope,
    step: 'reassign' | 'handover' | 'brief',
    stepLabel: string,
    planContext?: ApplyPlanContext,
    expectedActionIds?: string[],
  ): Promise<ApplyResult> {
    const serverPlan = await this.ensureServerPlan(scope, planContext);
    const serverIds = new Set(serverPlan.actions.map((a) => a.id));
    let actionIds: string[] | undefined;
    if (step !== 'brief') {
      const requested = expectedActionIds ?? planContext?.approvedActionIds ?? [];
      const exact = requested.filter((id) => serverIds.has(id));
      if (exact.length > 0) {
        actionIds = exact;
      } else if (requested.length === 0) {
        actionIds = [];
      } else {
        // Fallback: if browser action IDs diverged slightly, match all actions for this step.
        actionIds = serverPlan.actions.map((a) => a.id);
      }
    }

    const allItems: BackendApplyPlanData['items'] = [];
    const seen = new Set<string>();
    let last: BackendApplyPlanData | null = null;
    for (let attempt = 0; attempt < MAX_PARTIAL_LOOPS; attempt++) {
      last = await call<BackendApplyPlanData>(RESOLVERS.applyPlan, {
        planId: serverPlan.planId,
        step,
        ...(actionIds ? { actionIds } : {}),
      });
      for (const item of last.items ?? []) {
        const key = `${item.actionId}:${item.item}`;
        if (!seen.has(key)) {
          seen.add(key);
          allItems.push(item);
        }
      }
      if (last.status !== 'partial') break;
    }
    if (!last) throw new DataError(`The backend did not report what happened to ${stepLabel}.`, 'shape');
    return mapApplyResponse({ ...last, items: allItems }, stepLabel);
  }

  async applyReassignments(scope: GraphScope, items: ReassignItem[], docHandoffs: DocHandoffItem[], planContext?: ApplyPlanContext): Promise<ApplyResult> {
    const ids = [...items.map((i) => i.actionId), ...docHandoffs.map((d) => d.actionId)];
    return this.runApplyStep(scope, 'reassign', 'the reassignments', planContext, ids);
  }

  async createHandoverTasks(scope: GraphScope, items: HandoverTaskItem[], planContext?: ApplyPlanContext): Promise<ApplyResult> {
    const ids = items.map((i) => i.actionId);
    return this.runApplyStep(scope, 'handover', 'the handover tasks', planContext, ids);
  }

  async publishRecoveryBrief(scope: GraphScope, _brief: RecoveryBrief, planContext?: ApplyPlanContext): Promise<ApplyResult> {
    return this.runApplyStep(scope, 'brief', 'the recovery brief', planContext);
  }

  async askRebalance(ask: RebalanceAsk): Promise<RebalanceOutcome> {
    try {
      const { rovo } = await loadBridge();
      if ((await rovo.isEnabled()) !== true) return { kind: 'unavailable', reason: 'Rovo is not enabled on this site.' };
      await rovo.open({ type: 'forge', ...REBALANCE_AGENT, prompt: ask.prompt });
      return { kind: 'rovo-opened' };
    } catch (error) {
      return { kind: 'unavailable', reason: messageOf(error) };
    }
  }

  async openStudio(scope: GraphScope): Promise<boolean> {
    try {
      const { router } = await loadBridge();
      const { projectKey } = await this.scopeOf(scope);
      await router.navigate({ target: 'module', moduleKey: STUDIO_MODULE_KEY, ...(projectKey ? { projectKey } : {}) });
      return true;
    } catch {
      return false;
    }
  }
}

export { actionTargetKey };
