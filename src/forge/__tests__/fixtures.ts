/**
 * Payloads recorded from a One Atlassian demo site on 9 Dec 2026 (Jira REST v3
 * `search/jql` and `remotelink`, Confluence REST v2 `pages` and `versions`,
 * Teamwork Graph `atlassianUserInTeams`), trimmed to a handful of items.
 * Account ids, people's names and the site name were replaced with made-up
 * ones; avatar, `self` and e-mail fields were removed. The shapes, field names,
 * issue-link directions and status categories are exactly what the site sent.
 */

import type { GraphTeamRaw, JiraIssueRaw, JiraUserRaw, PageRaw, PageVersionRaw, RemoteLinkRaw } from '../ingest/types';

export const SITE = 'https://example-site.atlassian.net';

const nadia: JiraUserRaw = { accountId: 'acct-001', displayName: 'Nadia Brooks', accountType: 'atlassian', active: true };
const owen: JiraUserRaw = { accountId: 'acct-002', displayName: 'Owen Park', accountType: 'atlassian', active: true };
const lucia: JiraUserRaw = { accountId: 'acct-003', displayName: 'Lucia Ferrand', accountType: 'atlassian', active: true };
const samir: JiraUserRaw = { accountId: 'acct-004', displayName: 'Samir Haddad', accountType: 'atlassian', active: true };

export const USERS: JiraUserRaw[] = [
  nadia,
  owen,
  lucia,
  samir,
  { accountId: 'acct-bot', displayName: 'config-fy26-bot', accountType: 'atlassian', active: true },
  { accountId: 'acct-agent', displayName: 'Rebalance', accountType: 'app', active: true },
  { accountId: 'acct-gone', displayName: 'Greta Lindqvist', accountType: 'atlassian', active: false },
];

const deliverable = { id: '10047', description: '', name: 'Deliverable', subtask: false, hierarchyLevel: 1 };
const task = { id: '10002', description: 'A small, distinct piece of work.', name: 'Task', subtask: false, hierarchyLevel: 0 };
const planning = { description: '', name: 'Planning', id: '10012', statusCategory: { id: 4, key: 'indeterminate', colorName: 'yellow', name: 'In Progress' } };
const toDo = { description: '', name: 'To Do', id: '10000', statusCategory: { id: 2, key: 'new', colorName: 'blue-gray', name: 'To Do' } };
const blocks = { id: '10000', name: 'Blocks', inward: 'is blocked by', outward: 'blocks' };
const relates = { id: '10003', name: 'Relates', inward: 'relates to', outward: 'relates to' };
const parent = { id: '66407', key: 'MC-69', fields: { summary: 'Launch Campaign', status: planning, priority: { name: 'Critical', id: '10000' }, issuetype: deliverable } };
const stub = (id: string, key: string, summary: string): { id: string; key: string; fields: { summary: string; status: typeof toDo; issuetype: typeof task } } => ({ id, key, fields: { summary, status: toDo, issuetype: task } });

export const ISSUES: JiraIssueRaw[] = [
  {
    id: '66407',
    key: 'MC-69',
    fields: {
      summary: 'Launch Campaign',
      issuetype: deliverable,
      components: [],
      created: '2026-12-09T13:14:20.464-0500',
      reporter: owen,
      fixVersions: [],
      priority: { name: 'Critical' },
      timetracking: {},
      labels: ['blastradius-demo'],
      duedate: '2027-01-21',
      issuelinks: [],
      assignee: nadia,
      updated: '2026-12-09T13:15:11.889-0500',
      status: planning,
    },
  },
  {
    id: '66415',
    key: 'MC-77',
    fields: {
      summary: 'Finalize launch messaging and positioning',
      issuetype: task,
      parent,
      components: [],
      created: '2026-12-09T13:14:23.186-0500',
      reporter: owen,
      fixVersions: [],
      priority: { name: 'Critical' },
      timetracking: {},
      labels: ['blastradius-demo'],
      duedate: '2026-12-22',
      issuelinks: [
        { id: '59302', type: blocks, outwardIssue: stub('66413', 'MC-75', 'Approve launch marketing claims') },
        { id: '59322', type: relates, inwardIssue: stub('66425', 'MC-87', 'Handover: Finalize launch messaging and positioning') },
      ],
      assignee: nadia,
      updated: '2026-12-09T13:15:25.387-0500',
      status: planning,
    },
  },
  {
    id: '66417',
    key: 'MC-79',
    fields: {
      summary: 'Press and partner outreach kit',
      issuetype: task,
      parent,
      components: [],
      created: '2026-12-09T13:14:23.597-0500',
      reporter: owen,
      fixVersions: [],
      priority: { name: 'High' },
      timetracking: {},
      labels: ['blastradius-demo'],
      duedate: '2027-01-15',
      issuelinks: [
        { id: '59305', type: blocks, inwardIssue: stub('66413', 'MC-75', 'Approve launch marketing claims') },
        { id: '59317', type: blocks, outwardIssue: stub('66421', 'MC-83', 'Launch run-of-show and go / no-go') },
        { id: '59319', type: relates, inwardIssue: stub('66427', 'MC-89', 'Press and partner outreach kit (part 2 of 2)') },
      ],
      assignee: lucia,
      updated: '2026-12-09T13:15:26.659-0500',
      status: toDo,
    },
  },
  {
    id: '66418',
    key: 'MC-80',
    fields: {
      summary: 'Build launch email sequence',
      issuetype: task,
      parent,
      components: [],
      created: '2026-12-09T13:14:23.636-0500',
      reporter: owen,
      fixVersions: [],
      priority: { name: 'High' },
      timetracking: {},
      labels: ['blastradius-demo'],
      duedate: '2027-01-14',
      issuelinks: [{ id: '59316', type: blocks, outwardIssue: stub('66421', 'MC-83', 'Launch run-of-show and go / no-go') }],
      assignee: samir,
      updated: '2026-12-09T13:14:28.099-0500',
      status: toDo,
    },
  },
  {
    id: '66421',
    key: 'MC-83',
    fields: {
      summary: 'Launch run-of-show and go / no-go',
      issuetype: task,
      parent,
      components: [],
      created: '2026-12-09T13:14:24.275-0500',
      reporter: owen,
      fixVersions: [],
      priority: { name: 'Critical' },
      timetracking: {},
      labels: ['blastradius-demo'],
      duedate: '2027-01-21',
      issuelinks: [
        { id: '59316', type: blocks, inwardIssue: stub('66418', 'MC-80', 'Build launch email sequence') },
        { id: '59317', type: blocks, inwardIssue: stub('66417', 'MC-79', 'Press and partner outreach kit') },
        { id: '59320', type: relates, inwardIssue: stub('66426', 'MC-88', 'Handover: Launch run-of-show and go / no-go') },
      ],
      assignee: samir,
      updated: '2026-12-09T13:15:25.067-0500',
      status: toDo,
    },
  },
];

export const REMOTE_LINKS: Record<string, RemoteLinkRaw[]> = {
  '66407': [
    {
      id: 10105,
      globalId: 'blastradius-demo:page:3997697:66407',
      application: {},
      object: { url: `${SITE}/wiki/spaces/MC/pages/3997697/Q1+Launch+Plan+Quillpond+Pro+blastradius-demo`, title: 'Q1 Launch Plan: Quillpond Pro [blastradius-demo]' },
    },
  ],
};

export const PAGE: PageRaw = {
  authorId: 'acct-002',
  ownerId: 'acct-002',
  createdAt: '2026-12-09T18:14:31.123Z',
  id: '3997697',
  version: { number: 1, authorId: 'acct-002', createdAt: '2026-12-09T18:14:31.123Z' },
  spaceId: '2490371',
  status: 'current',
  title: 'Q1 Launch Plan: Quillpond Pro [blastradius-demo]',
  _links: { webui: '/spaces/MC/pages/3997697/Q1+Launch+Plan+Quillpond+Pro+blastradius-demo' },
};

export const PAGE_VERSIONS: PageVersionRaw[] = [{ number: 1, authorId: 'acct-002', createdAt: '2026-12-09T18:14:31.123Z' }];

/** `atlassianUserInTeams` edges as the graph returned them, including the null nodes of a refused team lookup. */
export const TEAM_EDGES: Array<{ node: GraphTeamRaw | null }> = [
  { node: { id: 'ari:cloud:identity::team/f98d7fdc-4e2b-45cc-a8b7-862b2b9e1e69', displayName: 'Team Pulse' } },
  { node: { id: 'ari:cloud:identity::team/a140f552-5822-41f8-b79e-10270d83dd50', displayName: 'Team Echo' } },
  { node: null },
];
