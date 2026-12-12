import { describe, expect, it } from 'vitest';
import { DEMO_LABEL, demoSeedBlueprint } from '../../data/demo-org';
import { buildSeedPlan, eligibleUsers, mapPersonas, pickEpicType, pickPriorityName, pickTaskType } from '../seed/plan';
import type { SiteIssueType } from '../seed/plan';
import { USERS } from './fixtures';

const blueprint = demoSeedBlueprint('2026-12-09');
// Issue types recorded from three projects of the demo site.
const BUSINESS: SiteIssueType[] = [
  { id: '10002', name: 'Task', hierarchyLevel: 0, subtask: false },
  { id: '10003', name: 'Sub-task', hierarchyLevel: -1, subtask: true },
  { id: '10026', name: 'Marketing Asset', hierarchyLevel: 0, subtask: false },
  { id: '10044', name: 'Campaign', hierarchyLevel: 2, subtask: false },
  { id: '10047', name: 'Deliverable', hierarchyLevel: 1, subtask: false },
];
const SOFTWARE: SiteIssueType[] = [
  { id: '10000', name: 'Epic', hierarchyLevel: 1, subtask: false },
  { id: '10002', name: 'Task', hierarchyLevel: 0, subtask: false },
  { id: '10005', name: 'Bug', hierarchyLevel: 0, subtask: false },
  { id: '10048', name: 'Risk', hierarchyLevel: 1, subtask: false },
];
const PRIORITIES = ['Critical', 'Highest', 'High', 'Medium', 'Low', 'Lowest', 'Informational'];
const site = (extra?: object) => ({ projectKey: 'MC', users: USERS, currentAccountId: 'acct-002', issueTypes: BUSINESS, priorityNames: PRIORITIES, ...extra });

describe('who can play a persona', () => {
  it('keeps active people and drops bots, apps, agents and inactive accounts', () => {
    expect(eligibleUsers(USERS).map((u) => u.displayName)).toEqual(['Lucia Ferrand', 'Nadia Brooks', 'Owen Park', 'Samir Haddad']);
    const bots = ['field-demo-bot', 'provision-fy26-4-bot', 'OneAtlassian Bitbucket0', 'Bitbucket Pipelines'].map((displayName, i) => ({ accountId: `b${i}`, displayName, accountType: 'atlassian', active: true }));
    expect(eligibleUsers(bots)).toEqual([]);
    expect(eligibleUsers([null as never, {}, { accountId: 'x', displayName: '  ' }])).toEqual([]);
  });

  it('casts in name order, the current user last, and leaves the rest fictional', () => {
    const cast = mapPersonas(blueprint, USERS, 'acct-002');
    expect(cast).toHaveLength(11);
    expect(cast.slice(0, 4).map((p) => p.mappedName)).toEqual(['Lucia Ferrand', 'Nadia Brooks', 'Samir Haddad', 'Owen Park']);
    expect(cast.slice(4).every((p) => p.accountId === null && p.mappedName === null)).toBe(true);
    expect(new Set(cast.filter((p) => p.accountId).map((p) => p.accountId)).size).toBe(4); // nobody plays two roles
  });

  it('works on a site with nobody else: every persona is fictional except the current user', () => {
    const cast = mapPersonas(blueprint, [{ accountId: 'me', displayName: 'Only Person', accountType: 'atlassian', active: true }], 'me');
    expect(cast.filter((p) => p.accountId)).toHaveLength(1);
  });
});

describe('what the project offers', () => {
  it('uses Epic when there is one and another level-1 type when there is not', () => {
    expect(pickEpicType(SOFTWARE)?.name).toBe('Epic');
    expect(pickEpicType(BUSINESS)?.name).toBe('Deliverable');
    expect(pickEpicType([{ id: '1', name: 'Task', hierarchyLevel: 0, subtask: false }])).toBeNull();
    expect(pickTaskType(BUSINESS)?.name).toBe('Task');
    expect(pickTaskType([{ id: '9', name: 'Request', hierarchyLevel: 0, subtask: false }])?.name).toBe('Request');
  });

  it('maps engine priorities onto the names the site has', () => {
    expect(pickPriorityName('critical', PRIORITIES)).toBe('Critical');
    expect(pickPriorityName('critical', ['Highest', 'High', 'Low'])).toBe('Highest');
    expect(pickPriorityName('medium', ['P1', 'P2'])).toBeNull();
  });
});

describe('buildSeedPlan', () => {
  const plan = buildSeedPlan(blueprint, site());

  it('plans the whole blueprint, every item tagged', () => {
    expect(plan.ok).toBe(true);
    expect([plan.epics.length, plan.issues.length, plan.links.length, plan.pages.length]).toEqual([6, 15, 17, 7]);
    expect([...plan.epics, ...plan.issues].every((spec) => spec.labels.includes(DEMO_LABEL))).toBe(true);
    expect(plan.pages.every((page) => page.title.endsWith(`[${DEMO_LABEL}]`) && page.body.includes(DEMO_LABEL))).toBe(true);
    expect(plan.epics.every((spec) => spec.issueTypeId === '10047')).toBe(true);
    expect(plan.issues.every((spec) => spec.issueTypeId === '10002' && spec.parentDemoKey?.startsWith('epic:'))).toBe(true);
  });

  it('assigns real people in Jira and records fictional owners for the overlay only', () => {
    const messaging = plan.issues.find((spec) => spec.demoKey === 'issue:launch-messaging')!;
    expect(messaging.assigneeAccountId).toBe('acct-003'); // Priya is played by Lucia
    expect(messaging.overlay).toMatchObject({ remainingEffortDays: 6, component: 'Messaging', fictionalOwner: null });
    const terms = plan.issues.find((spec) => spec.demoKey === 'issue:subscription-terms')!; // Helena has no real person here
    expect(terms.assigneeAccountId).toBeNull();
    expect(terms.overlay.fictionalOwner).toBe('person:helena-sorensen');
    expect(plan.warnings.join(' ')).toMatch(/4 people for 11 practice roles; 7 role\(s\) are fictional/);
  });

  it('keeps dates, priorities and statuses from the blueprint', () => {
    const campaign = plan.epics.find((spec) => spec.demoKey === 'epic:launch-campaign')!;
    const source = blueprint.epics.find((epic) => epic.demoKey === 'epic:launch-campaign')!;
    expect(campaign).toMatchObject({ dueDate: source.dueDate, priorityName: 'Critical', status: 'in_progress' });
    expect(campaign.overlay).toMatchObject({ startDate: source.startDate, team: 'team:marketing', goals: source.goals });
  });

  it('escapes page content', () => {
    expect(plan.pages.find((page) => page.demoKey === 'doc:messaging-brief')?.body ?? plan.pages.map((p) => p.body).join('')).not.toMatch(/&(?!amp;|lt;|gt;|quot;)/);
  });

  it('refuses a project with no epic-level type, creating nothing', () => {
    const blocked = buildSeedPlan(blueprint, site({ issueTypes: [{ id: '1', name: 'Task', hierarchyLevel: 0, subtask: false }] }));
    expect(blocked.ok).toBe(false);
    expect(blocked.blocker).toMatch(/no epic-level issue type/);
    expect(blocked.epics.length + blocked.issues.length + blocked.pages.length).toBe(0);
  });
});
