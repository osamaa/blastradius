/**
 * Loads one Jira project (and the Confluence pages linked to it) into an
 * `OrgGraph`.
 *
 *   1. Jira REST v3      work items, parents, issue links, assignees   (primary)
 *   2. Jira remote links which Confluence pages document which item    (primary)
 *   3. Confluence REST v2 pages, owners, version authors               (primary)
 *   4. Teamwork Graph    teams, memberships, goal links                (enrichment, best effort)
 *   5. Demo overlay      what only the practice-data seeder knows      (labelled `demo`)
 *
 * Nothing here throws to the caller: every failure becomes a warning and the
 * graph is built from whatever did arrive.
 */

import { DEMO_LABEL, DEMO_PRESETS } from '../../data/demo-org';
import type { DemoPreset } from '../../data/demo-org';
import type { OrgGraph, Shock } from '../../engine/types';
import { confluence, enc, graphBudget, jira, pool, teamworkGraph } from '../http';
import type { GraphBudget } from '../http';
import { store } from '../store';
import type { SeedState } from '../store';
import { buildOrgGraph, isHuman, pageIdFromRemoteLink } from './map';
import type {
  Enrichment,
  GraphGoalRaw,
  GraphTeamRaw,
  IngestStats,
  JiraIssueRaw,
  JiraUserRaw,
  PageBundle,
  PageRaw,
  PageVersionRaw,
  PersonRef,
  RemoteLinkRaw,
} from './types';

export const MAX_ISSUES = 300;
const MAX_REMOTE_LINK_LOOKUPS = 60;
const MAX_PAGES = 25;
const MAX_TEAM_LOOKUPS = 14;
const MAX_GOAL_LOOKUPS = 10;
const GRAPH_CACHE_MINUTES = 15;

const ISSUE_FIELDS = ['summary', 'issuetype', 'status', 'assignee', 'reporter', 'priority', 'duedate', 'created', 'updated', 'parent', 'issuelinks', 'labels', 'components', 'fixVersions', 'timetracking'];

export type LoadScope = 'auto' | 'demo' | 'project';

export interface LoadOptions {
  projectKey: string;
  cloudId: string;
  siteUrl: string;
  scope?: LoadScope;
  /** Milliseconds Teamwork Graph may take in total. 0 skips it. */
  graphBudgetMs?: number;
}

export interface LoadMeta {
  projectKey: string;
  projectName: string | null;
  projectId: string | null;
  /** 'demo' = only the practice org; 'project' = the project's own open work. */
  scope: 'demo' | 'project';
  referenceDate: string;
  loadedAt: string;
  tookMs: number;
  stats: IngestStats;
  sources: {
    jira: { ok: boolean; issues: number; truncated: boolean };
    confluence: { ok: boolean; pages: number };
    teamworkGraph: { status: Enrichment['status']; asked: number; answered: number; attempts: number; rateLimited: number; cachedAt: string | null };
  };
  demo: { seeded: boolean; status: SeedState['status'] | null; seededAt: string | null; spaceKey: string | null; fictionalPeople: number };
}

export interface LoadResult {
  graph: OrgGraph;
  warnings: string[];
  people: PersonRef[];
  demoIds: Record<string, string>;
  /** The three demo scenarios with ids translated to this graph. Empty unless the practice org is loaded. */
  presets: DemoPreset[];
  meta: LoadMeta;
}

export const isProjectKey = (value: unknown): value is string => typeof value === 'string' && /^[A-Z][A-Z0-9_]{1,19}$/.test(value);

export function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

/** Demo presets with persona / epic ids replaced by the ids they have in the loaded graph. */
export function translatePresets(demoIds: Record<string, string>, people: PersonRef[], graph: OrgGraph): DemoPreset[] {
  const personByPersona = new Map<string, string>();
  for (const p of people) if (p.personaKey) personByPersona.set(p.personaKey, p.nodeId);
  const has = new Set(graph.nodes.map((node) => node.id));
  const out: DemoPreset[] = [];
  for (const preset of DEMO_PRESETS) {
    const shocks: Shock[] = [];
    for (const shock of preset.shocks) {
      if (shock.type === 'remove_person') {
        const id = personByPersona.get(shock.personId);
        if (id && has.has(id)) shocks.push({ ...shock, personId: id });
      } else if (shock.type === 'slip') {
        const id = demoIds[shock.nodeId];
        if (id && has.has(id)) shocks.push({ ...shock, nodeId: id });
      } else if (has.has(shock.teamId)) {
        shocks.push({ ...shock });
      }
    }
    if (shocks.length === preset.shocks.length) {
      const first = shocks[0];
      // Say who plays the persona on this site, so the label matches the graph.
      let description = preset.description;
      if (first?.type === 'remove_person') {
        const who = people.find((p) => p.nodeId === first.personId);
        if (who && !who.fictional) description = `${who.name} (playing the launch lead in the practice org) leaves the company.`;
      }
      out.push({ ...preset, description, shocks });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Jira
// ---------------------------------------------------------------------------

async function searchIssues(jql: string, warnings: string[]): Promise<{ ok: boolean; issues: JiraIssueRaw[]; truncated: boolean }> {
  const issues: JiraIssueRaw[] = [];
  let token: string | undefined;
  for (let page = 0; page < Math.ceil(MAX_ISSUES / 100); page++) {
    const res = await jira<{ issues?: JiraIssueRaw[]; nextPageToken?: string; isLast?: boolean }>('POST', '/rest/api/3/search/jql', {
      jql,
      fields: ISSUE_FIELDS,
      maxResults: 100,
      ...(token ? { nextPageToken: token } : {}),
    });
    if (!res.ok || !res.body) {
      warnings.push(`Jira search failed (${res.error ?? 'no response'}).`);
      return { ok: issues.length > 0, issues, truncated: false };
    }
    issues.push(...(res.body.issues ?? []));
    token = res.body.nextPageToken;
    if (!token || res.body.isLast) return { ok: true, issues, truncated: false };
  }
  return { ok: true, issues: issues.slice(0, MAX_ISSUES), truncated: true };
}

export async function assignableUsers(projectKey: string): Promise<JiraUserRaw[]> {
  const out: JiraUserRaw[] = [];
  for (let startAt = 0; startAt < 400; startAt += 100) {
    const res = await jira<JiraUserRaw[]>('GET', `/rest/api/3/user/assignable/search?project=${enc(projectKey)}&startAt=${startAt}&maxResults=100`);
    if (!res.ok || !Array.isArray(res.body)) break;
    out.push(...res.body);
    if (res.body.length < 100) break;
  }
  return out;
}

async function lookupUsers(accountIds: string[]): Promise<JiraUserRaw[]> {
  if (accountIds.length === 0) return [];
  const query = accountIds.slice(0, 90).map((id) => `accountId=${enc(id)}`).join('&');
  const res = await jira<{ values?: JiraUserRaw[] }>('GET', `/rest/api/3/user/bulk?maxResults=100&${query}`);
  return res.ok && Array.isArray(res.body?.values) ? res.body.values : [];
}

// ---------------------------------------------------------------------------
// Confluence
// ---------------------------------------------------------------------------

async function loadPage(pageId: string, spaceKeys: Map<string, string>): Promise<PageBundle | null> {
  const [page, versions] = await Promise.all([
    confluence<PageRaw>('GET', `/wiki/api/v2/pages/${enc(pageId)}`),
    confluence<{ results?: PageVersionRaw[] }>('GET', `/wiki/api/v2/pages/${enc(pageId)}/versions?limit=50`),
  ]);
  if (!page.ok || !page.body || typeof page.body.id !== 'string') return null;
  return { page: page.body, versions: versions.ok ? (versions.body?.results ?? []) : [], spaceKey: page.body.spaceId ? (spaceKeys.get(page.body.spaceId) ?? null) : null };
}

// ---------------------------------------------------------------------------
// Teamwork Graph enrichment
// ---------------------------------------------------------------------------

const Q_USER_TEAMS = `query blastradius_userTeams($userId: ID!) {
  atlassianUserInTeams(userId: $userId, first: 25) {
    edges { node { __typename ... on AtlassianTeam { id displayName } } }
    pageInfo { hasNextPage endCursor }
  }
}`;

const Q_ITEM_GOALS = `query blastradius_workItemGoals($id: ID!) {
  jiraWorkItemGoals(id: $id, first: 25) {
    edges { node { __typename ... on AtlassianGoal { id key name url dueDateEndedAt owner { __typename id name } } } }
    pageInfo { hasNextPage endCursor }
  }
}`;

const Q_SPACE_TEAMS = `query blastradius_spaceTeams($spaceAri: ID!) {
  atlassianTeamsBySpace(spaceAri: $spaceAri, first: 25) {
    edges { node { __typename ... on AtlassianTeam { id displayName } } }
    pageInfo { hasNextPage endCursor }
  }
}`;

interface Connection<N> {
  edges?: Array<{ node?: N | null } | null> | null;
}

/** Non-null nodes of a connection. Null nodes (app accounts, deleted items, refused teams) are skipped. */
function nodesOf<N>(connection: Connection<N> | null | undefined): N[] {
  const out: N[] = [];
  for (const edge of connection?.edges ?? []) if (edge && edge.node) out.push(edge.node);
  return out;
}

export async function enrichFromGraph(
  args: { cloudId: string; projectKey: string; projectId: string | null; accountIds: string[]; epicIssueIds: string[] },
  budget: GraphBudget,
): Promise<Enrichment> {
  const teamsByAccount: Record<string, GraphTeamRaw[]> = {};
  const goalsByIssueId: Record<string, GraphGoalRaw[]> = {};
  let projectTeams: GraphTeamRaw[] = [];

  const jobs: Array<() => Promise<void>> = [];
  for (const accountId of args.accountIds.slice(0, MAX_TEAM_LOOKUPS)) {
    jobs.push(async () => {
      const answer = await teamworkGraph<{ atlassianUserInTeams?: Connection<GraphTeamRaw> }>(Q_USER_TEAMS, { userId: `ari:cloud:identity::user/${accountId}` }, 'blastradius_userTeams', budget);
      if (answer.data?.atlassianUserInTeams) teamsByAccount[accountId] = nodesOf(answer.data.atlassianUserInTeams);
    });
  }
  for (const issueId of args.epicIssueIds.slice(0, MAX_GOAL_LOOKUPS)) {
    jobs.push(async () => {
      const answer = await teamworkGraph<{ jiraWorkItemGoals?: Connection<GraphGoalRaw> }>(Q_ITEM_GOALS, { id: `ari:cloud:jira:${args.cloudId}:issue/${issueId}` }, 'blastradius_workItemGoals', budget);
      if (answer.data?.jiraWorkItemGoals) goalsByIssueId[issueId] = nodesOf(answer.data.jiraWorkItemGoals);
    });
  }
  if (args.projectId) {
    jobs.push(async () => {
      const answer = await teamworkGraph<{ atlassianTeamsBySpace?: Connection<GraphTeamRaw> }>(Q_SPACE_TEAMS, { spaceAri: `ari:cloud:jira:${args.cloudId}:project/${args.projectId}` }, 'blastradius_spaceTeams', budget);
      if (answer.data?.atlassianTeamsBySpace) projectTeams = nodesOf(answer.data.atlassianTeamsBySpace);
    });
  }
  await pool(jobs, 6, (job) => job());

  const status: Enrichment['status'] = budget.asked === 0 ? 'skipped' : budget.answered === budget.asked ? 'ok' : budget.answered === 0 ? 'unavailable' : 'partial';
  const live: Enrichment = { status, teamsByAccount, goalsByIssueId, projectTeams, queries: { asked: budget.asked, answered: budget.answered, attempts: budget.attempts, rateLimited: budget.rateLimited } };

  // Cache what answered; fill the gaps of a weak answer from a recent cache.
  const cached = await store.getGraphCache(args.projectKey);
  const fresh = cached && Date.now() - Date.parse(cached.at) < GRAPH_CACHE_MINUTES * 60_000 ? cached : null;
  if (status !== 'ok' && fresh) {
    let filled = 0;
    for (const [accountId, teams] of Object.entries(fresh.enrichment.teamsByAccount ?? {})) {
      if (!(accountId in teamsByAccount) && args.accountIds.includes(accountId)) {
        teamsByAccount[accountId] = teams;
        filled += 1;
      }
    }
    for (const [issueId, goals] of Object.entries(fresh.enrichment.goalsByIssueId ?? {})) {
      if (!(issueId in goalsByIssueId) && args.epicIssueIds.includes(issueId)) {
        goalsByIssueId[issueId] = goals;
        filled += 1;
      }
    }
    if (projectTeams.length === 0 && (fresh.enrichment.projectTeams ?? []).length > 0) projectTeams = fresh.enrichment.projectTeams;
    if (filled > 0) {
      live.cachedAt = fresh.at;
      live.projectTeams = projectTeams;
      if (live.status === 'unavailable') live.status = 'partial';
    }
  }
  if (budget.answered > 0) {
    const merged: Enrichment = { ...live, teamsByAccount: { ...(fresh?.enrichment.teamsByAccount ?? {}), ...teamsByAccount }, goalsByIssueId: { ...(fresh?.enrichment.goalsByIssueId ?? {}), ...goalsByIssueId }, cachedAt: null };
    await store.setGraphCache(args.projectKey, merged);
  }
  return live;
}

// ---------------------------------------------------------------------------
// Orchestration
// ---------------------------------------------------------------------------

export async function loadOrgGraph(options: LoadOptions): Promise<LoadResult> {
  const started = Date.now();
  const warnings: string[] = [];
  const projectKey = options.projectKey;
  const referenceDate = todayIso();

  const [seed, project] = await Promise.all([
    store.getSeed(projectKey),
    jira<{ id?: string; name?: string }>('GET', `/rest/api/3/project/${enc(projectKey)}`),
  ]);
  if (!project.ok) warnings.push(`Could not read project ${projectKey} (${project.error ?? 'no response'}). Check that you can browse it.`);
  const projectId = project.body?.id ?? null;
  const projectName = project.body?.name ?? null;

  const wantDemo = options.scope === 'demo' || ((options.scope ?? 'auto') === 'auto' && !!seed);
  const scope: 'demo' | 'project' = wantDemo && seed ? 'demo' : 'project';
  if (options.scope === 'demo' && !seed) warnings.push('The practice org has not been seeded in this project yet; showing the project itself.');
  const overlay = scope === 'demo' ? seed : null;

  const jql =
    scope === 'demo'
      ? `project = "${projectKey}" AND labels = "${DEMO_LABEL}" ORDER BY created ASC`
      : `project = "${projectKey}" AND (statusCategory != Done OR resolved >= -30d) ORDER BY updated DESC`;

  const [search, assignable] = await Promise.all([searchIssues(jql, warnings), assignableUsers(projectKey)]);
  const issues = search.issues;

  // Teamwork Graph runs alongside the Confluence work, inside its own time budget.
  const accountIds = new Set<string>();
  for (const issue of issues) {
    const a = issue.fields?.assignee;
    if (isHuman(a)) accountIds.add(a.accountId);
  }
  for (const persona of overlay?.personas ?? []) if (persona.accountId) accountIds.add(persona.accountId);
  const epicIssueIds = issues.filter((issue) => (issue.fields?.issuetype?.hierarchyLevel ?? 0) >= 1).map((issue) => issue.id);
  const budget = graphBudget(options.graphBudgetMs ?? 6000);
  const enrichmentPromise: Promise<Enrichment | null> =
    (options.graphBudgetMs ?? 6000) > 0 && issues.length > 0
      ? enrichFromGraph({ cloudId: options.cloudId, projectKey, projectId, accountIds: [...accountIds], epicIssueIds }, budget).catch((error) => {
          warnings.push(`Teamwork Graph enrichment failed (${String(error).slice(0, 120)}).`);
          return null;
        })
      : Promise.resolve(null);

  // Remote links: epics first, then the most recently updated items, up to the cap.
  const ordered = [...issues].sort((a, b) => (b.fields?.issuetype?.hierarchyLevel ?? 0) - (a.fields?.issuetype?.hierarchyLevel ?? 0));
  const lookups = ordered.slice(0, MAX_REMOTE_LINK_LOOKUPS);
  const remoteLinks: Record<string, RemoteLinkRaw[]> = {};
  let remoteFailures = 0;
  await pool(lookups, 8, async (issue) => {
    const res = await jira<RemoteLinkRaw[]>('GET', `/rest/api/3/issue/${enc(issue.id)}/remotelink`);
    if (res.ok && Array.isArray(res.body)) remoteLinks[issue.id] = res.body;
    else remoteFailures += 1;
  });
  if (remoteFailures > 0) warnings.push(`Could not read the links of ${remoteFailures} work item(s); some pages may be missing.`);
  if (issues.length > lookups.length) warnings.push(`Page links were read for ${lookups.length} of ${issues.length} work items.`);

  const pageIds = new Set<string>(Object.keys(overlay?.pages ?? {}));
  for (const links of Object.values(remoteLinks)) {
    for (const link of links) {
      const id = pageIdFromRemoteLink(link);
      if (id) pageIds.add(id);
    }
  }
  const wantedPages = [...pageIds].slice(0, MAX_PAGES);
  if (pageIds.size > wantedPages.length) warnings.push(`${pageIds.size} linked pages found; the first ${MAX_PAGES} are loaded.`);

  let confluenceOk = true;
  const spaceKeys = new Map<string, string>();
  const pages: PageBundle[] = [];
  if (wantedPages.length > 0) {
    const spaces = await confluence<{ results?: Array<{ id?: string; key?: string }> }>('GET', '/wiki/api/v2/spaces?limit=250');
    if (spaces.ok) {
      for (const space of spaces.body?.results ?? []) if (space.id && space.key) spaceKeys.set(space.id, space.key);
    } else {
      confluenceOk = false;
    }
    const loaded = await pool(wantedPages, 6, (id) => loadPage(id, spaceKeys));
    for (const bundle of loaded) if (bundle) pages.push(bundle);
    const missing = loaded.filter((bundle) => !bundle).length;
    if (missing > 0) warnings.push(`${missing} linked Confluence page(s) could not be read (deleted, restricted, or Confluence is not connected to this app).`);
  }

  // Display names for page people we have not met in Jira.
  const known = new Set<string>(assignable.map((user) => user.accountId ?? ''));
  const unknown = new Set<string>();
  for (const bundle of pages) {
    for (const id of [bundle.page.ownerId, bundle.page.authorId, ...bundle.versions.map((v) => v.authorId)]) if (id && !known.has(id)) unknown.add(id);
  }
  const extraUsers = await lookupUsers([...unknown]);

  const enrichment = await enrichmentPromise;
  const mapped = buildOrgGraph({
    referenceDate,
    siteUrl: options.siteUrl,
    projectKey,
    projectName,
    issues,
    users: [...assignable, ...extraUsers],
    remoteLinks,
    pages,
    enrichment,
    overlay,
    truncated: search.truncated,
  });
  warnings.push(...mapped.warnings);
  if (seed && scope === 'demo' && seed.status !== 'ready') warnings.push('The practice org is only partly seeded. Run "Seed Demo Org" again to finish it.');

  const fictionalPeople = mapped.people.filter((p) => p.fictional).length;
  return {
    graph: mapped.graph,
    warnings,
    people: mapped.people,
    demoIds: mapped.demoIds,
    presets: scope === 'demo' ? translatePresets(mapped.demoIds, mapped.people, mapped.graph) : [],
    meta: {
      projectKey,
      projectName,
      projectId,
      scope,
      referenceDate,
      loadedAt: new Date().toISOString(),
      tookMs: Date.now() - started,
      stats: mapped.stats,
      sources: {
        jira: { ok: search.ok, issues: issues.length, truncated: search.truncated },
        confluence: { ok: confluenceOk, pages: pages.length },
        teamworkGraph: {
          status: enrichment?.status ?? 'skipped',
          asked: budget.asked,
          answered: budget.answered,
          attempts: budget.attempts,
          rateLimited: budget.rateLimited,
          cachedAt: enrichment?.cachedAt ?? null,
        },
      },
      demo: { seeded: !!seed, status: seed?.status ?? null, seededAt: seed?.seededAt ?? null, spaceKey: seed?.spaceKey ?? null, fictionalPeople },
    },
  };
}
