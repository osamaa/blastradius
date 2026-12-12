/**
 * Pure mapping: Jira REST v3, Confluence REST v2 and Teamwork Graph payloads
 * (plus the demo overlay) -> the engine's `OrgGraph`.
 *
 * No I/O, no clock, no Forge imports: everything here is unit-tested with
 * recorded fixtures. It never throws on odd data; whatever it cannot use is
 * dropped and reported in `warnings`.
 *
 * Provenance (`source`) rules:
 *   jira            issues, epics, assignees, parents, issue links, remote links, versions-as-goals
 *   confluence      pages, page owners, version authors
 *   teamwork-graph  teams, team membership, goals and goal links
 *   demo            anything only the practice-data overlay knows (modelled history,
 *                   demo teams and goals, fictional people)
 */

import { makeEdgeId } from '../../engine/graph';
import type {
  DataSource,
  EdgeType,
  GraphEdge,
  GraphNode,
  IsoDate,
  OrgGraph,
  PersonNode,
  Priority,
  WorkStatus,
} from '../../engine/types';
import type {
  GraphTeamRaw,
  IngestInput,
  IngestOutput,
  JiraIssueRaw,
  JiraUserRaw,
  PersonRef,
  RemoteLinkRaw,
} from './types';

/** At most this many Teamwork Graph teams are added to one graph (largest first). */
export const MAX_GRAPH_TEAMS = 8;
const SECONDS_PER_WORK_DAY = 8 * 3600;

export function toIsoDate(value: string | null | undefined): IsoDate | null {
  if (typeof value !== 'string') return null;
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(value);
  return match ? (match[1] as string) : null;
}

export function mapPriority(name: string | null | undefined): Priority | null {
  if (!name) return null;
  const n = name.toLowerCase();
  if (/critical|highest|blocker|urgent/.test(n)) return 'critical';
  if (/high|major/.test(n)) return 'high';
  if (/low|minor|trivial|informational/.test(n)) return 'low';
  if (/medium|normal/.test(n)) return 'medium';
  return null;
}

export function mapStatus(status: { name?: string | null; statusCategory?: { key?: string | null } | null } | null | undefined): WorkStatus {
  const category = status?.statusCategory?.key ?? '';
  if (category === 'done') return 'done';
  if (/block|imped|on hold|waiting/i.test(status?.name ?? '')) return 'blocked';
  if (category === 'indeterminate') return 'in_progress';
  return 'todo';
}

/** A real person: an active or inactive Atlassian account, not an app, agent or portal customer. */
export function isHuman(user: JiraUserRaw | null | undefined): user is JiraUserRaw & { accountId: string } {
  return !!user && typeof user.accountId === 'string' && user.accountId.length > 0 && (user.accountType ?? 'atlassian') === 'atlassian';
}

export function personNodeId(accountId: string): string {
  return `person:${accountId}`;
}

export function accountIdFromAri(ari: string | null | undefined): string | null {
  if (typeof ari !== 'string') return null;
  const match = /^ari:cloud:identity::user\/(.+)$/.exec(ari);
  return match ? (match[1] as string) : null;
}

function teamNodeId(ari: string): string {
  const match = /team\/(.+)$/.exec(ari);
  return `team:${match ? match[1] : ari}`;
}

/** The Confluence page id a Jira remote link points at, or null when it is not a page link. */
export function pageIdFromRemoteLink(link: RemoteLinkRaw | null | undefined): string | null {
  if (!link) return null;
  const url = link.object?.url ?? '';
  const fromPath = /\/wiki\/(?:spaces\/[^/]+\/)?pages\/(\d+)/.exec(url);
  if (fromPath) return fromPath[1] as string;
  const fromQuery = /[?&]pageId=(\d+)/.exec(url) ?? /pageId=(\d+)/.exec(link.globalId ?? '');
  return fromQuery ? (fromQuery[1] as string) : null;
}

function isEpicLevel(issue: JiraIssueRaw): boolean {
  return (issue.fields?.issuetype?.hierarchyLevel ?? 0) >= 1;
}

export function workNodeId(issue: JiraIssueRaw): string {
  return `${isEpicLevel(issue) ? 'epic' : 'issue'}:${issue.id}`;
}

export function buildOrgGraph(input: IngestInput): IngestOutput {
  const warnings: string[] = [];
  const nodes = new Map<string, GraphNode>();
  const edges = new Map<string, GraphEdge>();
  const overlay = input.overlay;
  const siteUrl = (input.siteUrl ?? '').replace(/\/+$/, '');

  const addEdge = (type: EdgeType, from: string, to: string, source: DataSource, extra?: Partial<GraphEdge>): void => {
    const id = makeEdgeId(type, from, to);
    const existing = edges.get(id);
    if (existing) {
      // Same relation seen twice (e.g. several page versions): keep the stronger evidence.
      if (extra?.weight != null) existing.weight = Math.max(existing.weight ?? 0, extra.weight);
      if (extra?.lastActivity && (!existing.lastActivity || extra.lastActivity > existing.lastActivity)) existing.lastActivity = extra.lastActivity;
      return;
    }
    edges.set(id, { id, type, from, to, source, ...extra });
  };

  // --- People directory ----------------------------------------------------
  const users = new Map<string, JiraUserRaw>();
  const remember = (user: JiraUserRaw | null | undefined): void => {
    if (!user || typeof user.accountId !== 'string' || !user.accountId) return;
    const known = users.get(user.accountId);
    if (!known || (!known.displayName && user.displayName)) users.set(user.accountId, { ...known, ...user });
  };
  for (const user of Array.isArray(input.users) ? input.users : []) remember(user);
  const issues = (Array.isArray(input.issues) ? input.issues : []).filter((issue): issue is JiraIssueRaw => !!issue && typeof issue.id === 'string' && typeof issue.key === 'string');
  for (const issue of issues) {
    remember(issue.fields?.assignee);
    remember(issue.fields?.reporter);
  }

  const personaByAccount = new Map<string, NonNullable<typeof overlay>['personas'][number]>();
  const personaNode = new Map<string, string>();
  if (overlay) {
    for (const persona of overlay.personas) {
      if (persona.accountId) {
        personaByAccount.set(persona.accountId, persona);
        personaNode.set(persona.demoKey, personNodeId(persona.accountId));
      } else {
        personaNode.set(persona.demoKey, persona.demoKey);
      }
    }
  }

  let nonHumanAssignees = 0;
  /** Adds the person node on first use and returns its id; null when the account is not a person. */
  const person = (accountId: string | null | undefined, fallbackName?: string | null, source: DataSource = 'jira'): string | null => {
    if (!accountId) return null;
    const user = users.get(accountId);
    if (user && !isHuman(user)) return null;
    const id = personNodeId(accountId);
    if (!nodes.has(id)) {
      const persona = personaByAccount.get(accountId);
      const node: PersonNode = {
        id,
        kind: 'person',
        label: user?.displayName || fallbackName || 'Unknown user',
        source,
        key: accountId,
        active: user?.active ?? true,
      };
      if (persona) {
        node.role = persona.role;
        node.capacityDaysPerWeek = persona.capacityDaysPerWeek;
        node.baseLoadDaysPerWeek = persona.baseLoadDaysPerWeek;
      }
      nodes.set(id, node);
    }
    return id;
  };
  /** The node id for a demo persona (a real mapped user, or a fictional person node). */
  const personaPerson = (demoKey: string | null | undefined): string | null => {
    if (!overlay || !demoKey) return null;
    const persona = overlay.personas.find((p) => p.demoKey === demoKey);
    if (!persona) return null;
    if (persona.accountId) return person(persona.accountId, persona.mappedName ?? persona.name);
    if (!nodes.has(persona.demoKey)) {
      nodes.set(persona.demoKey, {
        id: persona.demoKey,
        kind: 'person',
        label: persona.name,
        source: 'demo',
        role: persona.role,
        capacityDaysPerWeek: persona.capacityDaysPerWeek,
        baseLoadDaysPerWeek: persona.baseLoadDaysPerWeek,
        active: true,
      });
    }
    return persona.demoKey;
  };

  // --- Work items ----------------------------------------------------------
  const byId = new Map<string, JiraIssueRaw>();
  for (const issue of issues) byId.set(issue.id, issue);
  const demoIds: Record<string, string> = {};
  let externalBlockers = 0;

  for (const issue of issues) {
    const f = issue.fields ?? {};
    const epic = isEpicLevel(issue);
    const id = workNodeId(issue);
    const extra = overlay?.issues[issue.id];
    if (extra) demoIds[extra.demoKey] = id;
    const remaining = f.timetracking?.remainingEstimateSeconds;
    const node: GraphNode = {
      id,
      kind: epic ? 'epic' : 'issue',
      label: f.summary || issue.key,
      source: 'jira',
      key: issue.key,
      url: siteUrl ? `${siteUrl}/browse/${issue.key}` : null,
      status: mapStatus(f.status),
      dueDate: toIsoDate(f.duedate),
      startDate: extra?.startDate ?? toIsoDate(f.created),
      priority: mapPriority(f.priority?.name),
      projectKey: issue.key.split('-')[0] ?? input.projectKey,
      component: f.components?.[0]?.name ?? extra?.component ?? null,
      remainingEffortDays: typeof remaining === 'number' && remaining >= 0 ? Math.round((remaining / SECONDS_PER_WORK_DAY) * 100) / 100 : (extra?.remainingEffortDays ?? null),
    };
    nodes.set(id, node);
  }

  const childCount = new Map<string, number>();
  const epicOfIssue = (issue: JiraIssueRaw, depth = 0): string | null => {
    const parentId = issue.fields?.parent?.id;
    if (!parentId || depth > 3) return null;
    const parent = byId.get(parentId);
    if (!parent) return null;
    return isEpicLevel(parent) ? workNodeId(parent) : epicOfIssue(parent, depth + 1);
  };

  for (const issue of issues) {
    if (isEpicLevel(issue)) continue;
    const epicId = epicOfIssue(issue);
    if (epicId) {
      addEdge('child_of', workNodeId(issue), epicId, 'jira');
      childCount.set(epicId, (childCount.get(epicId) ?? 0) + 1);
    }
  }

  for (const issue of issues) {
    const f = issue.fields ?? {};
    const id = workNodeId(issue);
    const epic = isEpicLevel(issue);
    const extra = overlay?.issues[issue.id];

    // Owner / assignee. An epic's Jira assignee is the person accountable for it.
    let ownerId: string | null = null;
    if (f.assignee?.accountId) {
      ownerId = person(f.assignee.accountId, f.assignee.displayName);
      if (!ownerId) nonHumanAssignees += 1;
    }
    let ownerSource: DataSource = 'jira';
    if (!ownerId && extra?.fictionalOwner) {
      ownerId = personaPerson(extra.fictionalOwner);
      ownerSource = 'demo';
    }
    if (ownerId) {
      if (epic) {
        addEdge('owned_by', id, ownerId, ownerSource);
        if ((childCount.get(id) ?? 0) === 0) addEdge('assigned_to', id, ownerId, ownerSource);
      } else {
        addEdge('assigned_to', id, ownerId, ownerSource);
      }
    }

    // The reporter knows something about the item too.
    if (f.reporter?.accountId && f.reporter.accountId !== f.assignee?.accountId && !extra) {
      const reporterId = person(f.reporter.accountId, f.reporter.displayName);
      if (reporterId) addEdge('contributed_to', reporterId, id, 'jira', { weight: 1, lastActivity: toIsoDate(f.created) });
    }

    // Blockers. `inwardIssue` on a "Blocks" link means "this issue is blocked by that one".
    for (const link of Array.isArray(f.issuelinks) ? f.issuelinks : []) {
      if (!link || !/block/i.test(`${link.type?.name ?? ''} ${link.type?.outward ?? ''}`)) continue;
      const blocker = link.inwardIssue;
      const blocked = link.outwardIssue;
      if (blocker?.id) {
        const other = byId.get(blocker.id);
        if (other) addEdge('blocks', workNodeId(other), id, 'jira');
        else if (blocker.fields?.status?.statusCategory?.key !== 'done') {
          const node = nodes.get(id);
          if (node && (node.kind === 'issue' || node.kind === 'epic') && node.status !== 'done') {
            node.status = 'blocked';
            externalBlockers += 1;
          }
        }
      } else if (blocked?.id) {
        const other = byId.get(blocked.id);
        if (other) addEdge('blocks', id, workNodeId(other), 'jira');
      }
    }
  }
  if (externalBlockers > 0) warnings.push(`${externalBlockers} work item(s) wait on an open blocker outside this view; they are shown as blocked.`);
  if (nonHumanAssignees > 0) warnings.push(`${nonHumanAssignees} work item(s) are assigned to an app or agent account and are treated as unowned.`);
  if (input.truncated) warnings.push(`This project has more work items than BlastRadius loads at once; the ${issues.length} most recently updated open items are shown.`);

  // --- Goals derived from Jira fix versions (only when a version is unreleased) ---
  for (const issue of issues) {
    const epicId = isEpicLevel(issue) ? workNodeId(issue) : epicOfIssue(issue);
    if (!epicId) continue;
    for (const version of issue.fields?.fixVersions ?? []) {
      if (!version?.id || version.released) continue;
      const goalId = `goal:version:${version.id}`;
      if (!nodes.has(goalId)) {
        nodes.set(goalId, {
          id: goalId,
          kind: 'goal',
          label: `Release ${version.name ?? version.id} (from the Jira version)`,
          source: 'jira',
          key: version.name ?? null,
          targetDate: toIsoDate(version.releaseDate),
          status: 'in_progress',
        });
      }
      addEdge('supports', epicId, goalId, 'jira');
    }
  }

  // --- Demo overlay: teams, goals, modelled activity -------------------------
  if (overlay) {
    for (const team of overlay.teams) nodes.set(team.demoKey, { id: team.demoKey, kind: 'team', label: team.name, source: 'demo' });
    const teamIds = new Set(overlay.teams.map((t) => t.demoKey));
    for (const persona of overlay.personas) {
      const id = personaPerson(persona.demoKey);
      if (id && teamIds.has(persona.team)) addEdge('member_of', id, persona.team, 'demo');
    }
    for (const goal of overlay.goals) {
      nodes.set(goal.demoKey, {
        id: goal.demoKey,
        kind: 'goal',
        label: goal.name,
        source: 'demo',
        key: goal.key,
        targetDate: goal.targetDate,
        priority: goal.priority,
        status: 'in_progress',
      });
      const owner = personaPerson(goal.owner);
      if (owner) addEdge('owned_by', goal.demoKey, owner, 'demo');
    }
    for (const [issueId, extra] of Object.entries(overlay.issues)) {
      const issue = byId.get(issueId);
      if (!issue) continue;
      const id = workNodeId(issue);
      if (extra.team && teamIds.has(extra.team)) addEdge('owned_by_team', id, extra.team, 'demo');
      for (const goal of extra.goals ?? []) if (nodes.has(goal)) addEdge('supports', id, goal, 'demo');
    }
    for (const item of overlay.activity) {
      const who = personaPerson(item.persona);
      const target = demoIds[item.target];
      if (who && target) addEdge('contributed_to', who, target, 'demo', { weight: item.weight, lastActivity: item.lastActivity });
    }
    const missing = Object.values(overlay.issues).filter((extra) => !demoIds[extra.demoKey]).length;
    if (missing > 0) warnings.push(`${missing} practice work item(s) recorded by the seeder were not found in Jira (deleted or moved).`);
  }

  // --- Confluence pages ------------------------------------------------------
  const pageIds = new Set<string>();
  for (const bundle of Array.isArray(input.pages) ? input.pages : []) {
    const page = bundle?.page;
    if (!page || typeof page.id !== 'string') continue;
    const id = `doc:${page.id}`;
    const extra = overlay?.pages[page.id];
    if (extra) demoIds[extra.demoKey] = id;
    pageIds.add(page.id);
    const versions = (Array.isArray(bundle.versions) ? bundle.versions : []).filter((v) => !!v);
    const owner = page.ownerId ?? page.authorId ?? null;
    let ownerReview: IsoDate | null = null;
    for (const version of versions) {
      const at = toIsoDate(version.createdAt);
      if (at && owner && version.authorId === owner && (!ownerReview || at > ownerReview)) ownerReview = at;
    }
    const webui = page._links?.webui ?? null;
    nodes.set(id, {
      id,
      kind: 'doc',
      // Seeded pages carry the tag in their real title; the graph shows the plain name.
      label: (extra ? (page.title ?? '').replace(/\s*\[blastradius-demo\]\s*$/, '') : page.title) || `Page ${page.id}`,
      source: 'confluence',
      // No `key`: a numeric page id reads badly in the engine's sentences. The id is in the node id (`doc:<pageId>`).
      key: null,
      url: siteUrl && webui ? `${siteUrl}/wiki${webui}` : null,
      docType: extra?.docType ?? null,
      priority: extra?.priority ?? null,
      spaceKey: bundle.spaceKey ?? null,
      lastModified: extra?.lastModified ?? toIsoDate(page.version?.createdAt) ?? toIsoDate(page.createdAt),
      // Review date: the last version the owner wrote. Later edits by others make the page "unreviewed".
      lastOwnerReview: extra ? extra.lastOwnerReview : ownerReview,
    });

    if (extra) {
      // Seeded pages were all written by the person who clicked "Seed"; their authorship is modelled.
      const ownerNode = personaPerson(extra.owner);
      if (ownerNode) addEdge('owned_by', id, ownerNode, 'demo');
      if (nodes.has(extra.team)) addEdge('owned_by_team', id, extra.team, 'demo');
      for (const contribution of extra.contributors) {
        const who = personaPerson(contribution.persona);
        if (who) addEdge('contributed_to', who, id, 'demo', { weight: contribution.weight, lastActivity: contribution.lastActivity });
      }
      for (const target of extra.documents) {
        const targetId = demoIds[target];
        if (targetId) addEdge('documents', id, targetId, 'demo');
      }
    } else {
      const ownerNode = person(owner, null, 'confluence');
      if (ownerNode) addEdge('owned_by', id, ownerNode, 'confluence');
      else if (owner) warnings.push(`Page "${page.title ?? page.id}" is owned by an app account or an unknown user; it is treated as having no owner.`);
      const counts = new Map<string, { weight: number; last: IsoDate | null }>();
      for (const version of versions) {
        if (!version.authorId) continue;
        const entry = counts.get(version.authorId) ?? { weight: 0, last: null };
        entry.weight += 1;
        const at = toIsoDate(version.createdAt);
        if (at && (!entry.last || at > entry.last)) entry.last = at;
        counts.set(version.authorId, entry);
      }
      for (const [accountId, entry] of counts) {
        const who = person(accountId, null, 'confluence');
        if (who) addEdge('contributed_to', who, id, 'confluence', { weight: entry.weight, lastActivity: entry.last });
      }
    }
  }

  // Jira remote links that point at a loaded page: doc -> work item.
  for (const [issueId, links] of Object.entries(input.remoteLinks ?? {})) {
    const issue = byId.get(issueId);
    if (!issue) continue;
    for (const link of Array.isArray(links) ? links : []) {
      const pageId = pageIdFromRemoteLink(link);
      if (pageId && pageIds.has(pageId)) {
        const id = makeEdgeId('documents', `doc:${pageId}`, workNodeId(issue));
        const existing = edges.get(id);
        if (existing) existing.source = 'jira';
        else addEdge('documents', `doc:${pageId}`, workNodeId(issue), 'jira');
      }
    }
  }

  // --- Teamwork Graph enrichment ---------------------------------------------
  const enrichment = input.enrichment;
  if (enrichment && enrichment.status !== 'skipped') {
    const members = new Map<string, { team: GraphTeamRaw; people: string[] }>();
    for (const [accountId, teams] of Object.entries(enrichment.teamsByAccount ?? {})) {
      const personId = personNodeId(accountId);
      if (!nodes.has(personId)) continue;
      for (const team of Array.isArray(teams) ? teams : []) {
        if (!team || typeof team.id !== 'string') continue; // null node: the teams service refused it
        const entry = members.get(team.id) ?? { team, people: [] };
        entry.people.push(personId);
        members.set(team.id, entry);
      }
    }
    const ranked = [...members.values()].sort((a, b) => b.people.length - a.people.length || String(a.team.displayName).localeCompare(String(b.team.displayName)));
    if (ranked.length > MAX_GRAPH_TEAMS) warnings.push(`Teamwork Graph returned ${ranked.length} teams for these people; the ${MAX_GRAPH_TEAMS} with the most members here are shown.`);
    for (const entry of ranked.slice(0, MAX_GRAPH_TEAMS)) {
      const id = teamNodeId(entry.team.id);
      nodes.set(id, { id, kind: 'team', label: entry.team.displayName || 'Unnamed team', source: 'teamwork-graph', key: entry.team.id });
      for (const personId of entry.people) addEdge('member_of', personId, id, 'teamwork-graph');
    }
    // A single team linked to the project owns its epics (unless the overlay already says who does).
    const projectTeams = (enrichment.projectTeams ?? []).filter((team) => team && typeof team.id === 'string');
    if (projectTeams.length === 1 && !overlay) {
      const team = projectTeams[0] as GraphTeamRaw;
      const id = teamNodeId(team.id);
      if (!nodes.has(id)) nodes.set(id, { id, kind: 'team', label: team.displayName || 'Unnamed team', source: 'teamwork-graph', key: team.id });
      for (const issue of issues) if (isEpicLevel(issue)) addEdge('owned_by_team', workNodeId(issue), id, 'teamwork-graph');
    }
    for (const [issueId, goals] of Object.entries(enrichment.goalsByIssueId ?? {})) {
      const issue = byId.get(issueId);
      if (!issue) continue;
      const epicId = isEpicLevel(issue) ? workNodeId(issue) : epicOfIssue(issue);
      if (!epicId) continue;
      for (const goal of Array.isArray(goals) ? goals : []) {
        if (!goal || typeof goal.id !== 'string') continue;
        const id = `goal:${goal.key || goal.id.split('/').pop()}`;
        if (!nodes.has(id)) {
          nodes.set(id, {
            id,
            kind: 'goal',
            label: goal.name || goal.key || 'Goal',
            source: 'teamwork-graph',
            key: goal.key ?? null,
            url: goal.url ?? null,
            targetDate: toIsoDate(goal.dueDateEndedAt),
            status: 'in_progress',
          });
          const ownerAccount = accountIdFromAri(goal.owner?.id);
          const owner = person(ownerAccount, goal.owner?.name, 'teamwork-graph');
          if (owner) addEdge('owned_by', id, owner, 'teamwork-graph');
        }
        addEdge('supports', epicId, id, 'teamwork-graph');
      }
    }
    if (enrichment.status === 'unavailable') warnings.push('Teamwork Graph did not answer, so teams and goal links from the graph are missing. Everything else comes from Jira and Confluence.');
    else if (enrichment.status === 'partial') warnings.push(`Teamwork Graph answered ${enrichment.queries.answered} of ${enrichment.queries.asked} queries; some teams or goal links may be missing.`);
    if (enrichment.cachedAt) warnings.push(`Teamwork Graph data is from the app's cache (${enrichment.cachedAt}).`);
  }

  // --- Output ----------------------------------------------------------------
  if (issues.length === 0) warnings.push(`No open work items were found in ${input.projectKey}.`);
  const nodeList = [...nodes.values()];
  const edgeList = [...edges.values()].filter((edge) => nodes.has(edge.from) && edge.to !== null && nodes.has(edge.to));
  const graph: OrgGraph = {
    schemaVersion: 1,
    referenceDate: input.referenceDate,
    name: input.projectName ? `${input.projectName} (${input.projectKey})` : input.projectKey,
    nodes: nodeList,
    edges: edgeList,
  };

  const people: PersonRef[] = [];
  for (const node of nodeList) {
    if (node.kind !== 'person') continue;
    const accountId = node.source === 'demo' ? null : (node.key ?? null);
    const persona = overlay?.personas.find((p) => (p.accountId ? p.accountId === accountId : p.demoKey === node.id));
    people.push({ nodeId: node.id, accountId, name: node.label, fictional: node.source === 'demo', personaKey: persona?.demoKey ?? null });
  }

  const bySource: Record<string, number> = {};
  for (const node of nodeList) bySource[node.source] = (bySource[node.source] ?? 0) + 1;
  for (const edge of edgeList) bySource[edge.source] = (bySource[edge.source] ?? 0) + 1;
  const count = (kind: GraphNode['kind']): number => nodeList.filter((node) => node.kind === kind).length;

  return {
    graph,
    warnings,
    people,
    demoIds,
    stats: {
      issues: count('issue'),
      epics: count('epic'),
      people: count('person'),
      docs: count('doc'),
      teams: count('team'),
      goals: count('goal'),
      edges: edgeList.length,
      bySource,
    },
  };
}
