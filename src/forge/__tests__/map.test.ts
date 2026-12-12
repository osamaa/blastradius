import { describe, expect, it } from 'vitest';
import { analyzeFragility, simulate } from '../../engine';
import { demoSeedBlueprint } from '../../data/demo-org';
import { translatePresets } from '../ingest/load';
import { buildOrgGraph, mapPriority, mapStatus, pageIdFromRemoteLink, MAX_GRAPH_TEAMS } from '../ingest/map';
import type { Enrichment, IngestInput, JiraIssueRaw, SeedOverlay } from '../ingest/types';
import { buildSeedPlan } from '../seed/plan';
import { ISSUES, PAGE, PAGE_VERSIONS, REMOTE_LINKS, SITE, TEAM_EDGES, USERS } from './fixtures';

const base = (extra?: Partial<IngestInput>): IngestInput => ({
  referenceDate: '2026-12-09',
  siteUrl: SITE,
  projectKey: 'MC',
  projectName: 'Marketing Content',
  issues: ISSUES,
  users: USERS,
  remoteLinks: REMOTE_LINKS,
  pages: [{ page: PAGE, versions: PAGE_VERSIONS, spaceKey: 'MC' }],
  enrichment: null,
  overlay: null,
  ...extra,
});

const edge = (out: ReturnType<typeof buildOrgGraph>, type: string, from: string, to: string) => out.graph.edges.find((e) => e.type === type && e.from === from && e.to === to);

describe('buildOrgGraph: recorded Jira and Confluence payloads', () => {
  const out = buildOrgGraph(base());

  it('maps a level-1 issue type to an epic and the rest to issues, with Jira provenance', () => {
    expect(out.stats).toMatchObject({ epics: 1, issues: 4, docs: 1 });
    const epic = out.graph.nodes.find((n) => n.id === 'epic:66407');
    expect(epic).toMatchObject({ kind: 'epic', key: 'MC-69', source: 'jira', status: 'in_progress', dueDate: '2027-01-21', priority: 'critical', url: `${SITE}/browse/MC-69` });
    expect(out.graph.edges.filter((e) => e.type === 'child_of' && e.source === 'jira')).toHaveLength(4);
  });

  it('reads the direction of "Blocks" links from either end and ignores other link types', () => {
    expect(edge(out, 'blocks', 'issue:66417', 'issue:66421')).toBeTruthy(); // MC-79 blocks MC-83
    expect(edge(out, 'blocks', 'issue:66418', 'issue:66421')).toBeTruthy(); // MC-80 blocks MC-83
    expect(out.graph.edges.filter((e) => e.type === 'blocks')).toHaveLength(2); // seen from both ends, stored once
  });

  it('marks an item blocked when its open blocker is outside the loaded set', () => {
    expect(out.graph.nodes.find((n) => n.id === 'issue:66417')).toMatchObject({ status: 'blocked' }); // waits on MC-75
    expect(out.warnings.join(' ')).toMatch(/1 work item\(s\) wait on an open blocker outside this view/);
  });

  it('assigns work, makes the epic assignee its owner and counts the reporter as a contributor', () => {
    expect(edge(out, 'assigned_to', 'issue:66421', 'person:acct-004')).toMatchObject({ source: 'jira' });
    expect(edge(out, 'owned_by', 'epic:66407', 'person:acct-001')).toBeTruthy();
    expect(edge(out, 'assigned_to', 'epic:66407', 'person:acct-001')).toBeFalsy(); // it has children: the work is theirs
    expect(edge(out, 'contributed_to', 'person:acct-002', 'issue:66421')).toMatchObject({ weight: 1, lastActivity: '2026-12-09' });
  });

  it('builds the page from Confluence and links it through the Jira remote link', () => {
    expect(out.graph.nodes.find((n) => n.id === 'doc:3997697')).toMatchObject({
      kind: 'doc',
      source: 'confluence',
      spaceKey: 'MC',
      lastModified: '2026-12-09',
      lastOwnerReview: '2026-12-09',
      url: `${SITE}/wiki/spaces/MC/pages/3997697/Q1+Launch+Plan+Quillpond+Pro+blastradius-demo`,
    });
    expect(edge(out, 'documents', 'doc:3997697', 'epic:66407')).toMatchObject({ source: 'jira' });
    expect(edge(out, 'owned_by', 'doc:3997697', 'person:acct-002')).toMatchObject({ source: 'confluence' });
    expect(edge(out, 'contributed_to', 'person:acct-002', 'doc:3997697')).toMatchObject({ source: 'confluence', weight: 1 });
  });

  it('produces a graph the engine accepts without warnings about its shape', () => {
    const report = analyzeFragility(out.graph);
    expect(report.warnings).toEqual([]);
    const result = simulate(out.graph, [{ type: 'remove_person', personId: 'person:acct-004' }]);
    expect(result.shocked.metrics.orphanedItems).toBe(2);
    expect(out.graph.edges.every((e) => out.graph.nodes.some((n) => n.id === e.from) && out.graph.nodes.some((n) => n.id === e.to))).toBe(true);
  });
});

describe('buildOrgGraph: sparse and hostile data', () => {
  it('never throws and returns an empty graph with a warning', () => {
    const out = buildOrgGraph({ ...base(), issues: [], pages: [], remoteLinks: {}, users: [] });
    expect(out.graph.nodes).toEqual([]);
    expect(out.warnings.join(' ')).toMatch(/No open work items were found in MC/);
    expect(() => buildOrgGraph({ referenceDate: '2026-12-09', siteUrl: '', projectKey: 'X' } as unknown as IngestInput)).not.toThrow();
  });

  it('tolerates null fields, unknown users and items assigned to an app or agent', () => {
    const odd: JiraIssueRaw[] = [
      { id: '1', key: 'X-1', fields: null },
      { id: '2', key: 'X-2', fields: { summary: null, assignee: { accountId: 'acct-agent', displayName: 'Rebalance', accountType: 'app' }, issuelinks: [null as never, { type: null }], parent: { id: '999' } } },
      { id: '3', key: 'X-3', fields: { assignee: null, reporter: null, status: null, priority: null, duedate: 'not-a-date' } },
      null as unknown as JiraIssueRaw,
    ];
    const out = buildOrgGraph({ ...base(), issues: odd, pages: [{ page: { id: '7', ownerId: 'acct-agent', title: null }, versions: [null as never, { authorId: null }] }], remoteLinks: { '2': [null as never, { object: null }] } });
    expect(out.stats.issues).toBe(3);
    expect(out.graph.nodes.find((n) => n.id === 'issue:2')).toMatchObject({ label: 'X-2', status: 'todo', priority: null });
    expect(out.graph.edges.filter((e) => e.type === 'assigned_to')).toHaveLength(0);
    expect(out.warnings.join(' ')).toMatch(/assigned to an app or agent account/);
    expect(out.warnings.join(' ')).toMatch(/owned by an app account or an unknown user/);
    expect(out.graph.nodes.find((n) => n.id === 'issue:3')).toMatchObject({ dueDate: null });
  });

  it('says so when the search was cut at the cap', () => {
    expect(buildOrgGraph(base({ truncated: true })).warnings.join(' ')).toMatch(/more work items than BlastRadius loads at once/);
  });
});

describe('buildOrgGraph: Teamwork Graph enrichment', () => {
  const teams = TEAM_EDGES.filter((e) => e.node).map((e) => e.node!);
  const enrichment = (extra?: Partial<Enrichment>): Enrichment => ({
    status: 'ok',
    teamsByAccount: { 'acct-001': teams, 'acct-004': [teams[0]!], 'acct-unknown': teams },
    goalsByIssueId: {
      '66407': [{ id: 'ari:cloud:townsquare:c1:goal/0982cd26', key: 'QJIKRAFE-17', name: 'Mobile usage boost', url: 'https://home.atlassian.com/goal/QJIKRAFE-17', dueDateEndedAt: '2027-01-16T00:00:00.000Z', owner: { id: 'ari:cloud:identity::user/acct-009', name: 'Imani Reyes' } }],
    },
    projectTeams: [],
    queries: { asked: 3, answered: 3, attempts: 5, rateLimited: 2 },
    ...extra,
  });

  it('adds teams, memberships and goals with teamwork-graph provenance', () => {
    const out = buildOrgGraph(base({ enrichment: enrichment() }));
    const pulse = out.graph.nodes.find((n) => n.kind === 'team' && n.label === 'Team Pulse');
    expect(pulse).toMatchObject({ source: 'teamwork-graph', id: 'team:f98d7fdc-4e2b-45cc-a8b7-862b2b9e1e69' });
    expect(out.graph.edges.filter((e) => e.type === 'member_of' && e.source === 'teamwork-graph')).toHaveLength(3);
    const goal = out.graph.nodes.find((n) => n.kind === 'goal');
    expect(goal).toMatchObject({ id: 'goal:QJIKRAFE-17', source: 'teamwork-graph', targetDate: '2027-01-16' });
    expect(edge(out, 'supports', 'epic:66407', 'goal:QJIKRAFE-17')).toMatchObject({ source: 'teamwork-graph' });
    expect(edge(out, 'owned_by', 'goal:QJIKRAFE-17', 'person:acct-009')).toBeTruthy();
    expect(out.graph.nodes.find((n) => n.id === 'person:acct-009')).toMatchObject({ label: 'Imani Reyes', source: 'teamwork-graph' });
  });

  it('skips null team nodes and caps the number of teams', () => {
    const many = Array.from({ length: 12 }, (_, i) => ({ id: `ari:cloud:identity::team/t${i}`, displayName: `Team ${i}` }));
    const out = buildOrgGraph(base({ enrichment: enrichment({ teamsByAccount: { 'acct-001': [null as never, ...many] } }) }));
    expect(out.stats.teams).toBe(MAX_GRAPH_TEAMS);
    expect(out.warnings.join(' ')).toMatch(/returned 12 teams/);
  });

  it('explains a graph that did not answer, or answered in part', () => {
    const none = buildOrgGraph(base({ enrichment: enrichment({ status: 'unavailable', teamsByAccount: {}, goalsByIssueId: {}, queries: { asked: 4, answered: 0, attempts: 32, rateLimited: 32 } }) }));
    expect(none.stats.teams).toBe(0);
    expect(none.warnings.join(' ')).toMatch(/Teamwork Graph did not answer/);
    const part = buildOrgGraph(base({ enrichment: enrichment({ status: 'partial', queries: { asked: 4, answered: 1, attempts: 20, rateLimited: 19 } }) }));
    expect(part.warnings.join(' ')).toMatch(/answered 1 of 4 queries/);
  });
});

describe('buildOrgGraph: the practice org overlay', () => {
  // Build the overlay the way the seeder does: plan from the blueprint, then pretend Jira returned ids.
  const blueprint = demoSeedBlueprint('2026-12-09');
  const plan = buildSeedPlan(blueprint, {
    projectKey: 'MC',
    users: USERS,
    currentAccountId: 'acct-002',
    issueTypes: [
      { id: '10002', name: 'Task', hierarchyLevel: 0, subtask: false },
      { id: '10047', name: 'Deliverable', hierarchyLevel: 1, subtask: false },
    ],
    priorityNames: ['Critical', 'Highest', 'High', 'Medium', 'Low'],
  });
  const account = (personaKey: string): string | null => plan.personas.find((p) => p.demoKey === personaKey)?.accountId ?? null;
  const name = (accountId: string | null): string => USERS.find((u) => u.accountId === accountId)?.displayName ?? '';
  const idOf = new Map<string, string>();
  const issues: JiraIssueRaw[] = [];
  const overlay: SeedOverlay = { personas: plan.personas, teams: blueprint.teams, goals: blueprint.goals.map((g) => ({ demoKey: g.demoKey, key: g.key, name: g.name, owner: g.owner, priority: g.priority, targetDate: g.targetDate })), issues: {}, pages: {}, activity: blueprint.activity };
  [...plan.epics, ...plan.issues].forEach((spec, index) => {
    const id = String(70000 + index);
    idOf.set(spec.demoKey, id);
    const owner = spec.assigneeAccountId;
    issues.push({
      id,
      key: `MC-${100 + index}`,
      fields: {
        summary: spec.summary,
        issuetype: { name: spec.kind === 'epic' ? 'Deliverable' : 'Task', hierarchyLevel: spec.kind === 'epic' ? 1 : 0 },
        status: { name: spec.status === 'in_progress' ? 'Planning' : 'To Do', statusCategory: { key: spec.status === 'in_progress' ? 'indeterminate' : 'new' } },
        assignee: owner ? { accountId: owner, displayName: name(owner), accountType: 'atlassian', active: true } : null,
        reporter: { accountId: 'acct-002', displayName: 'Owen Park', accountType: 'atlassian' },
        priority: { name: spec.priorityName },
        duedate: spec.dueDate,
        created: '2026-12-09T13:14:20.464-0500',
        parent: spec.parentDemoKey ? { id: idOf.get(spec.parentDemoKey), key: 'MC-1' } : null,
        labels: spec.labels,
        issuelinks: [],
      },
    });
    overlay.issues[id] = { ...spec.overlay, key: `MC-${100 + index}`, fictionalOwner: owner ? null : (spec.kind === 'epic' ? blueprint.epics.find((e) => e.demoKey === spec.demoKey)!.owner : blueprint.issues.find((i) => i.demoKey === spec.demoKey)!.assignee) };
  });
  for (const link of plan.links) {
    issues.find((i) => i.id === idOf.get(link.blocked))!.fields!.issuelinks!.push({ type: { name: 'Blocks', inward: 'is blocked by', outward: 'blocks' }, inwardIssue: { id: idOf.get(link.blocker)! } });
  }
  const pages = plan.pages.map((page, index) => {
    const id = String(90000 + index);
    overlay.pages[id] = page.overlay;
    return { page: { id, title: page.title, ownerId: 'acct-002', authorId: 'acct-002', version: { createdAt: '2026-12-09T18:14:31.123Z' } }, versions: [{ authorId: 'acct-002', createdAt: '2026-12-09T18:14:31.123Z' }], spaceKey: 'MC' };
  });
  const out = buildOrgGraph(base({ issues, pages, remoteLinks: {}, overlay }));

  it('plays personas with real people first and keeps the rest fictional, labelled demo', () => {
    // The fixture site has 3 usable people besides the bot, the agent and the inactive account.
    expect(plan.personas.filter((p) => p.accountId)).toHaveLength(4);
    expect(account('person:priya-raman')).toBe('acct-003'); // first in name order that is not the current user
    expect(plan.personas.find((p) => p.accountId === 'acct-002')?.demoKey).toBe('person:lena-fischer'); // the current user is cast last
    const fictional = out.people.filter((p) => p.fictional);
    expect(fictional).toHaveLength(7);
    expect(out.graph.nodes.filter((n) => n.kind === 'person' && n.source === 'demo')).toHaveLength(7);
    expect(out.graph.nodes.find((n) => n.id === 'person:acct-003')).toMatchObject({ label: 'Lucia Ferrand', role: 'Launch Lead', source: 'jira', baseLoadDaysPerWeek: 1 });
  });

  it('rebuilds the whole practice org: same shape as the blueprint graph', () => {
    expect(out.stats).toMatchObject({ epics: 6, issues: 15, docs: 7, goals: 3, people: 11 });
    expect(out.graph.nodes.filter((n) => n.kind === 'team' && n.source === 'demo')).toHaveLength(4);
    expect(out.graph.edges.filter((e) => e.type === 'blocks' && e.source === 'jira')).toHaveLength(17);
    expect(out.graph.edges.filter((e) => e.type === 'child_of')).toHaveLength(15);
    expect(out.graph.edges.filter((e) => e.type === 'supports' && e.source === 'demo').length).toBeGreaterThan(0);
    // Work of a fictional persona is unassigned in Jira and assigned in the graph by the overlay.
    expect(out.graph.edges.some((e) => e.type === 'assigned_to' && e.source === 'demo')).toBe(true);
    expect(out.graph.nodes.find((n) => n.kind === 'doc')?.label).not.toMatch(/blastradius-demo/);
    expect(out.warnings).toEqual([]);
  });

  it('gives the engine the same headline numbers as the pure demo graph', () => {
    const presets = translatePresets(out.demoIds, out.people, out.graph);
    expect(presets.map((p) => p.id)).toEqual(['lose-launch-lead', 'legal-review-slips', 'marketing-capacity-cut']);
    const first = simulate(out.graph, presets[0]!.shocks);
    expect(first.baseline.metrics.shipConfidence).toBe(94);
    expect(first.shocked.metrics).toMatchObject({ shipConfidence: 54, projectedSlipDays: 9 });
    expect(presets[0]!.description).toMatch(/Lucia Ferrand/);
    const second = simulate(out.graph, presets[1]!.shocks);
    expect(second.shocked.metrics).toMatchObject({ shipConfidence: 68, projectedSlipDays: 5 });
  });

  it('reports seeded items that have vanished from Jira', () => {
    const fewer = buildOrgGraph(base({ issues: issues.slice(0, 20), pages, remoteLinks: {}, overlay }));
    expect(fewer.warnings.join(' ')).toMatch(/1 practice work item\(s\) recorded by the seeder were not found/);
  });
});

describe('small mappers', () => {
  it('finds page ids in the remote-link shapes Jira uses', () => {
    expect(pageIdFromRemoteLink({ object: { url: `${SITE}/wiki/spaces/MC/pages/3997697/Some+Title` } })).toBe('3997697');
    expect(pageIdFromRemoteLink({ object: { url: `${SITE}/wiki/pages/viewpage.action?pageId=123` } })).toBe('123');
    expect(pageIdFromRemoteLink({ globalId: 'appId=abc&pageId=456', object: { url: `${SITE}/wiki/x/AQA9` } })).toBe('456');
    expect(pageIdFromRemoteLink({ object: { url: 'https://example.com/doc' } })).toBeNull();
    expect(pageIdFromRemoteLink(null)).toBeNull();
  });

  it('maps statuses by category, and names that mean blocked', () => {
    expect(mapStatus({ name: 'Planning', statusCategory: { key: 'indeterminate' } })).toBe('in_progress');
    expect(mapStatus({ name: 'Blocked', statusCategory: { key: 'indeterminate' } })).toBe('blocked');
    expect(mapStatus({ name: 'Shipped', statusCategory: { key: 'done' } })).toBe('done');
    expect(mapStatus(null)).toBe('todo');
  });

  it('maps the priority names of the demo site', () => {
    expect(['Critical', 'Highest', 'High', 'Medium', 'Low', 'Lowest', 'Informational'].map(mapPriority)).toEqual(['critical', 'critical', 'high', 'medium', 'low', 'low', 'low']);
    expect(mapPriority(undefined)).toBeNull();
  });
});
