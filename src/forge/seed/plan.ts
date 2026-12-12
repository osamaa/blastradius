/**
 * Pure planning for "Seed Demo Org": turns the demo blueprint plus what the
 * site offers (users, issue types, priorities) into the exact items to create.
 * No I/O; unit-tested.
 *
 * Personas are played by the site's real people first, so the seeded work is
 * really assigned in Jira and Teamwork Graph knows the assignees. Personas
 * left over on a sparse site stay fictional: their work is created unassigned
 * and the persona lives only in app storage, labelled `demo`.
 */

import { DEMO_LABEL } from '../../data/demo-org';
import type { DemoSeedBlueprint } from '../../data/demo-org';
import type { Priority, WorkStatus } from '../../engine/types';
import { isHuman } from '../ingest/map';
import type { JiraUserRaw, OverlayIssue, OverlayPage, OverlayPersona } from '../ingest/types';

export interface SiteIssueType {
  id: string;
  name: string;
  hierarchyLevel: number;
  subtask: boolean;
}

export interface SeedSite {
  projectKey: string;
  users: JiraUserRaw[];
  currentAccountId: string | null;
  issueTypes: SiteIssueType[];
  priorityNames: string[];
}

export interface IssueSpec {
  demoKey: string;
  kind: 'epic' | 'issue';
  /** Demo key of the epic a child issue belongs to. */
  parentDemoKey: string | null;
  issueTypeId: string;
  summary: string;
  description: string;
  labels: string[];
  assigneeAccountId: string | null;
  dueDate: string | null;
  priorityName: string | null;
  status: WorkStatus;
  overlay: OverlayIssue;
}

export interface PageSpec {
  demoKey: string;
  title: string;
  /** Confluence storage format. */
  body: string;
  overlay: OverlayPage;
}

export interface SeedPlan {
  ok: boolean;
  /** Why seeding cannot run here, when `ok` is false. */
  blocker: string | null;
  personas: OverlayPersona[];
  epics: IssueSpec[];
  issues: IssueSpec[];
  links: Array<{ blocker: string; blocked: string }>;
  pages: PageSpec[];
  warnings: string[];
}

const BOT_NAME = /(^|[\s_-])bot($|[\s_-])|-bot\d*$|bitbucket|pipelines|automation|addon|add-on|system|service account|\(app\)/i;

/** Real people who can play a persona: active human accounts that are not obvious bots. */
export function eligibleUsers(users: JiraUserRaw[]): Array<{ accountId: string; displayName: string }> {
  const seen = new Set<string>();
  const out: Array<{ accountId: string; displayName: string }> = [];
  for (const user of Array.isArray(users) ? users : []) {
    if (!isHuman(user) || user.active === false) continue;
    const name = (user.displayName ?? '').trim();
    if (!name || BOT_NAME.test(name) || seen.has(user.accountId)) continue;
    seen.add(user.accountId);
    out.push({ accountId: user.accountId, displayName: name });
  }
  return out.sort((a, b) => a.displayName.localeCompare(b.displayName) || a.accountId.localeCompare(b.accountId));
}

/**
 * Personas in blueprint order take users in name order. The person clicking
 * "Seed" goes last, so the leading personas (the ones the demo removes) are
 * played by somebody else whenever the site has anybody else.
 */
export function mapPersonas(blueprint: DemoSeedBlueprint, users: JiraUserRaw[], currentAccountId: string | null): OverlayPersona[] {
  const pool = eligibleUsers(users);
  const ordered = [...pool.filter((u) => u.accountId !== currentAccountId), ...pool.filter((u) => u.accountId === currentAccountId)];
  return blueprint.personas.map((persona, index) => {
    const user = ordered[index] ?? null;
    return {
      demoKey: persona.demoKey,
      name: persona.name,
      role: persona.role,
      team: persona.team,
      capacityDaysPerWeek: persona.capacityDaysPerWeek,
      baseLoadDaysPerWeek: persona.baseLoadDaysPerWeek,
      accountId: user?.accountId ?? null,
      mappedName: user?.displayName ?? null,
    };
  });
}

export function pickEpicType(types: SiteIssueType[]): SiteIssueType | null {
  const level1 = types.filter((t) => t.hierarchyLevel === 1 && !t.subtask);
  return level1.find((t) => /^epic$/i.test(t.name)) ?? level1.find((t) => /deliverable|feature|milestone/i.test(t.name)) ?? level1[0] ?? null;
}

export function pickTaskType(types: SiteIssueType[]): SiteIssueType | null {
  const level0 = types.filter((t) => t.hierarchyLevel === 0 && !t.subtask);
  return level0.find((t) => /^task$/i.test(t.name)) ?? level0.find((t) => /^story$/i.test(t.name)) ?? level0[0] ?? null;
}

export function pickPriorityName(priority: Priority, names: string[]): string | null {
  const wanted: Record<Priority, RegExp[]> = {
    critical: [/^critical$/i, /^highest$/i, /^blocker$/i, /^high$/i],
    high: [/^high$/i, /^major$/i],
    medium: [/^medium$/i, /^normal$/i],
    low: [/^low$/i, /^minor$/i, /^lowest$/i],
  };
  for (const pattern of wanted[priority]) {
    const hit = names.find((name) => pattern.test(name));
    if (hit) return hit;
  }
  return null;
}

const escapeHtml = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export const demoPageTitle = (title: string): string => `${title} [${DEMO_LABEL}]`;

export function demoPageBody(company: string, title: string, outline: string[], documents: string[]): string {
  const sections = outline.map((heading) => `<h2>${escapeHtml(heading)}</h2><p>Practice content for the ${escapeHtml(company)} launch. Replace with your own.</p>`).join('');
  const covers = documents.length ? `<p>This page documents: ${documents.map(escapeHtml).join(', ')}.</p>` : '';
  return (
    `<p><strong>Practice data created by BlastRadius (${DEMO_LABEL}).</strong> ${escapeHtml(company)} is an invented company. ` +
    `Use "Reset Demo Data" in BlastRadius to remove this page.</p>` +
    `<h1>${escapeHtml(title)}</h1>${covers}${sections}`
  );
}

export function buildSeedPlan(blueprint: DemoSeedBlueprint, site: SeedSite): SeedPlan {
  const warnings: string[] = [];
  const personas = mapPersonas(blueprint, site.users, site.currentAccountId);
  const epicType = pickEpicType(site.issueTypes);
  const taskType = pickTaskType(site.issueTypes);
  const empty = { personas, epics: [], issues: [], links: [], pages: [], warnings };
  if (!taskType) return { ok: false, blocker: `Project ${site.projectKey} has no standard issue type the practice work could use.`, ...empty };
  if (!epicType) {
    return {
      ok: false,
      blocker: `Project ${site.projectKey} has no epic-level issue type (Epic, Deliverable...). Open BlastRadius in a project that has one and seed there.`,
      ...empty,
    };
  }

  const real = personas.filter((p) => p.accountId).length;
  const fictional = personas.length - real;
  if (fictional > 0) {
    warnings.push(
      real === 0
        ? `No other people were found on this site, so all ${personas.length} practice people are fictional and their work is created unassigned.`
        : `This site has ${real} people for ${personas.length} practice roles; ${fictional} role(s) are fictional and their work is created unassigned.`,
    );
  }
  const accountOf = (personaKey: string): string | null => personas.find((p) => p.demoKey === personaKey)?.accountId ?? null;
  const note = `Practice data created by BlastRadius (${DEMO_LABEL}).`;
  const nameOf = new Map<string, string>();
  for (const epic of blueprint.epics) nameOf.set(epic.demoKey, epic.summary);
  for (const issue of blueprint.issues) nameOf.set(issue.demoKey, issue.summary);

  const epics: IssueSpec[] = blueprint.epics.map((epic) => {
    const account = accountOf(epic.owner);
    return {
      demoKey: epic.demoKey,
      kind: 'epic',
      parentDemoKey: null,
      issueTypeId: epicType.id,
      summary: epic.summary,
      description: `${epic.description}\n\n${note}`,
      labels: [DEMO_LABEL],
      assigneeAccountId: account,
      dueDate: epic.dueDate,
      priorityName: pickPriorityName(epic.priority, site.priorityNames),
      status: epic.status,
      overlay: {
        demoKey: epic.demoKey,
        key: '',
        kind: 'epic',
        startDate: epic.startDate,
        team: epic.team,
        goals: [...epic.goals],
        fictionalOwner: account ? null : epic.owner,
      },
    };
  });

  const issues: IssueSpec[] = blueprint.issues.map((issue) => {
    const account = accountOf(issue.assignee);
    return {
      demoKey: issue.demoKey,
      kind: 'issue',
      parentDemoKey: issue.epic,
      issueTypeId: taskType.id,
      summary: issue.summary,
      description: `${issue.description}\n\n${note}`,
      labels: [DEMO_LABEL],
      assigneeAccountId: account,
      dueDate: issue.dueDate,
      priorityName: pickPriorityName(issue.priority, site.priorityNames),
      status: issue.status,
      overlay: {
        demoKey: issue.demoKey,
        key: '',
        kind: 'issue',
        remainingEffortDays: issue.remainingEffortDays,
        component: issue.component,
        fictionalOwner: account ? null : issue.assignee,
      },
    };
  });

  const pages: PageSpec[] = blueprint.pages.map((page) => ({
    demoKey: page.demoKey,
    title: demoPageTitle(page.title),
    body: demoPageBody(blueprint.company, page.title, page.outline, page.documents.map((key) => nameOf.get(key) ?? key)),
    overlay: {
      demoKey: page.demoKey,
      docType: page.docType,
      priority: page.priority,
      owner: page.owner,
      team: page.team,
      documents: [...page.documents],
      contributors: page.contributors.map((c) => ({ persona: c.persona, weight: c.weight, lastActivity: c.lastActivity })),
      lastModified: page.lastModified,
      lastOwnerReview: page.lastOwnerReview,
    },
  }));

  return {
    ok: true,
    blocker: null,
    personas,
    epics,
    issues,
    links: blueprint.links.map((link) => ({ blocker: link.from, blocked: link.to })),
    pages,
    warnings,
  };
}
