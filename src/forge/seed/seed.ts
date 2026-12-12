/**
 * "Seed Demo Org" and "Reset Demo Data".
 *
 * Seeding writes the practice org into the project the user is looking at, as
 * that user. Everything it creates is tagged `blastradius-demo` (a Jira label;
 * for pages, a content property plus the tag in the title) and tracked in app
 * storage. Reset removes only items that are BOTH tracked and still tagged, so
 * it can never touch a customer's own work, and running it twice is harmless.
 *
 * A Forge resolver has 25 seconds. Both operations save their progress and
 * return `partial` when time runs short; calling again continues.
 */

import { DEMO_LABEL, demoSeedBlueprint } from '../../data/demo-org';
import { textDoc } from '../adf';
import type { Ctx } from '../context';
import { confluence, enc, jira, pool, rejectedFields } from '../http';
import { assignableUsers, todayIso } from '../ingest/load';
import { store } from '../store';
import type { SeedState } from '../store';
import { buildSeedPlan } from './plan';
import type { IssueSpec, SeedPlan, SiteIssueType } from './plan';

const TIME_LIMIT_MS = 18_000;

export interface SeedResult {
  status: 'ready' | 'partial' | 'blocked' | 'already_seeded';
  projectKey: string;
  spaceKey: string | null;
  message: string;
  counts: { epics: number; issues: number; links: number; pages: number; realPeople: number; fictionalPeople: number };
  cast: Array<{ persona: string; role: string; playedBy: string | null }>;
  failures: Array<{ item: string; reason: string }>;
  warnings: string[];
}

export interface ResetResult {
  status: 'done' | 'partial' | 'nothing_to_reset';
  projectKey: string;
  message: string;
  deleted: { issues: number; pages: number };
  alreadyGone: { issues: number; pages: number };
  /** Tracked items left alone because they no longer carry the tag. */
  leftAlone: Array<{ item: string; reason: string }>;
  /** Items carrying the tag that this app did not track; never touched. */
  untrackedTagged: number;
  failures: Array<{ item: string; reason: string }>;
}

function summarise(state: SeedState, status: SeedResult['status'], message: string, failures: SeedResult['failures']): SeedResult {
  const created = Object.keys(state.created);
  return {
    status,
    projectKey: state.projectKey,
    spaceKey: state.spaceKey,
    message,
    counts: {
      epics: created.filter((key) => key.startsWith('epic:')).length,
      issues: created.filter((key) => key.startsWith('issue:')).length,
      links: state.linksDone.length,
      pages: Object.keys(state.createdPages).length,
      realPeople: state.personas.filter((p) => p.accountId).length,
      fictionalPeople: state.personas.filter((p) => !p.accountId).length,
    },
    cast: state.personas.map((p) => ({ persona: p.name, role: p.role, playedBy: p.mappedName })),
    failures,
    warnings: [...state.warnings],
  };
}

async function readSite(projectKey: string): Promise<{ issueTypes: SiteIssueType[]; priorityNames: string[]; error: string | null }> {
  const [types, priorities] = await Promise.all([
    jira<{ issueTypes?: Array<{ id?: string; name?: string; hierarchyLevel?: number; subtask?: boolean }> }>('GET', `/rest/api/3/issue/createmeta/${enc(projectKey)}/issuetypes`),
    jira<Array<{ name?: string }>>('GET', '/rest/api/3/priority'),
  ]);
  if (!types.ok) return { issueTypes: [], priorityNames: [], error: `Could not read the issue types of ${projectKey} (${types.error}). You need permission to create work items there.` };
  return {
    issueTypes: (types.body?.issueTypes ?? []).filter((t) => t.id && t.name).map((t) => ({ id: String(t.id), name: String(t.name), hierarchyLevel: t.hierarchyLevel ?? 0, subtask: !!t.subtask })),
    priorityNames: Array.isArray(priorities.body) ? priorities.body.map((p) => p.name ?? '').filter(Boolean) : [],
    error: null,
  };
}

async function pickSpace(wanted: string | null | undefined, projectKey: string): Promise<{ id: string; key: string } | null> {
  for (const key of [wanted, projectKey]) {
    if (!key) continue;
    const res = await confluence<{ results?: Array<{ id?: string; key?: string }> }>('GET', `/wiki/api/v2/spaces?keys=${enc(key)}`);
    const hit = res.body?.results?.[0];
    if (res.ok && hit?.id && hit.key) return { id: hit.id, key: hit.key };
  }
  const all = await confluence<{ results?: Array<{ id?: string; key?: string; type?: string }> }>('GET', '/wiki/api/v2/spaces?limit=50&type=global');
  const first = all.body?.results?.find((space) => space.id && space.key);
  return all.ok && first?.id && first.key ? { id: first.id, key: first.key } : null;
}

async function createIssue(projectKey: string, spec: IssueSpec, parentKey: string | null, state: SeedState): Promise<{ id: string; key: string } | { error: string }> {
  const fields: Record<string, unknown> = {
    project: { key: projectKey },
    issuetype: { id: spec.issueTypeId },
    summary: spec.summary,
    description: textDoc(spec.description),
    labels: spec.labels,
  };
  if (spec.assigneeAccountId) fields.assignee = { accountId: spec.assigneeAccountId };
  if (spec.dueDate) fields.duedate = spec.dueDate;
  if (spec.priorityName) fields.priority = { name: spec.priorityName };
  if (parentKey) fields.parent = { key: parentKey };

  let res = await jira<{ id?: string; key?: string }>('POST', '/rest/api/3/issue', { fields });
  let droppedLabels = false;
  if (res.status === 400) {
    // The project's screens or permissions refuse some optional fields: create without them.
    const bad = rejectedFields(res.body).filter((field) => !['project', 'issuetype', 'summary'].includes(field) && field in fields);
    if (bad.length > 0) {
      for (const field of bad) delete fields[field];
      droppedLabels = bad.includes('labels');
      state.warnings.push(`"${spec.summary}": this project does not accept ${bad.join(', ')} on create; created without.`);
      if (bad.includes('assignee')) spec.assigneeAccountId = null;
      res = await jira<{ id?: string; key?: string }>('POST', '/rest/api/3/issue', { fields });
    }
  }
  if (!res.ok || !res.body?.id || !res.body.key) return { error: res.error ?? 'Jira did not return the new work item.' };
  const created = { id: res.body.id, key: res.body.key };
  if (droppedLabels) {
    // No tag, no item: Reset must be able to recognise everything the seeder made.
    const tag = await jira('PUT', `/rest/api/3/issue/${enc(created.id)}`, { update: { labels: [{ add: DEMO_LABEL }] } });
    if (!tag.ok) {
      await jira('DELETE', `/rest/api/3/issue/${enc(created.id)}`);
      return { error: `This project does not allow labels, so the item could not be tagged ${DEMO_LABEL} and was removed again.` };
    }
  }
  return created;
}

export async function seedDemoOrg(ctx: Ctx, args: { projectKey: string; spaceKey?: string | null }): Promise<SeedResult> {
  const deadline = Date.now() + TIME_LIMIT_MS;
  const outOfTime = (): boolean => Date.now() > deadline;
  const projectKey = args.projectKey;
  const failures: SeedResult['failures'] = [];

  let state = await store.getSeed(projectKey);
  if (state?.status === 'ready') return summarise(state, 'already_seeded', `The practice org is already in ${projectKey}. Reset it first to seed again.`, []);

  // The plan is rebuilt on every call from the same reference date, so a resumed run creates the same items.
  const referenceDate = state?.referenceDate ?? todayIso();
  const blueprint = demoSeedBlueprint(referenceDate);
  const [site, users] = await Promise.all([readSite(projectKey), assignableUsers(projectKey)]);
  const blank = (message: string): SeedResult => ({
    status: 'blocked',
    projectKey,
    spaceKey: null,
    message,
    counts: { epics: 0, issues: 0, links: 0, pages: 0, realPeople: 0, fictionalPeople: 0 },
    cast: [],
    failures: [],
    warnings: [],
  });
  if (site.error) return blank(site.error);
  const plan: SeedPlan = buildSeedPlan(blueprint, { projectKey, users, currentAccountId: ctx.accountId || null, issueTypes: site.issueTypes, priorityNames: site.priorityNames });
  if (!plan.ok) return blank(plan.blocker ?? 'Seeding is not possible in this project.');

  if (!state) {
    state = {
      version: 1,
      status: 'seeding',
      projectKey,
      spaceId: null,
      spaceKey: null,
      referenceDate,
      seededAt: new Date().toISOString(),
      seededBy: ctx.accountId,
      personas: plan.personas,
      teams: blueprint.teams.map((team) => ({ demoKey: team.demoKey, name: team.name })),
      goals: blueprint.goals.map((goal) => ({ demoKey: goal.demoKey, key: goal.key, name: goal.name, owner: goal.owner, priority: goal.priority, targetDate: goal.targetDate })),
      issues: {},
      pages: {},
      activity: blueprint.activity.map((a) => ({ persona: a.persona, target: a.target, weight: a.weight, lastActivity: a.lastActivity })),
      created: {},
      createdPages: {},
      linksDone: [],
      transitionsDone: false,
      extraIssues: [],
      extraPages: [],
      warnings: [...plan.warnings],
    };
    if (!(await store.setSeed(state))) return blank('App storage is not available, so the seeder could not track what it creates. Nothing was created.');
  } else {
    // A resumed run keeps the cast it started with.
    plan.personas = state.personas;
  }
  const s: SeedState = state;
  const castAccount = (personaKey: string | null | undefined): string | null => s.personas.find((p) => p.demoKey === personaKey)?.accountId ?? null;

  const createAll = async (specs: IssueSpec[]): Promise<void> => {
    const todo = specs.filter((spec) => !s.created[spec.demoKey]);
    await pool(todo, 5, async (spec) => {
      if (outOfTime()) return;
      const parentKey = spec.parentDemoKey ? (s.created[spec.parentDemoKey]?.key ?? null) : null;
      // Resumed runs must assign to the cast that was saved, not to a freshly computed one.
      const owner = spec.kind === 'epic' ? blueprint.epics.find((e) => e.demoKey === spec.demoKey)?.owner : blueprint.issues.find((i) => i.demoKey === spec.demoKey)?.assignee;
      spec.assigneeAccountId = castAccount(owner);
      const result = await createIssue(projectKey, spec, parentKey, s);
      if ('error' in result) {
        failures.push({ item: spec.summary, reason: result.error });
        return;
      }
      s.created[spec.demoKey] = result;
      s.issues[result.id] = { ...spec.overlay, key: result.key, fictionalOwner: spec.assigneeAccountId ? null : (owner ?? null) };
    });
    await store.setSeed(s);
  };

  // 1. Epics, then their work items.
  await createAll(plan.epics);
  if (!outOfTime()) await createAll(plan.issues);

  // 2. "Blocks" links between the work items.
  if (!outOfTime() && s.linksDone.length < plan.links.length) {
    const types = await jira<{ issueLinkTypes?: Array<{ name?: string; outward?: string }> }>('GET', '/rest/api/3/issueLinkType');
    const blocks = types.body?.issueLinkTypes?.find((t) => /^blocks$/i.test(t.name ?? '')) ?? types.body?.issueLinkTypes?.find((t) => /^blocks$/i.test(t.outward ?? ''));
    if (!blocks?.name) {
      if (!s.warnings.some((w) => w.includes('"Blocks"'))) s.warnings.push('This site has no "Blocks" link type, so the practice work items are not linked.');
    } else {
      const done = new Set(s.linksDone);
      const todo = plan.links.filter((link) => !done.has(`${link.blocker}|${link.blocked}`) && s.created[link.blocker] && s.created[link.blocked]);
      await pool(todo, 5, async (link) => {
        if (outOfTime()) return;
        // inwardIssue blocks outwardIssue.
        const res = await jira('POST', '/rest/api/3/issueLink', {
          type: { name: blocks.name },
          inwardIssue: { key: s.created[link.blocker]?.key },
          outwardIssue: { key: s.created[link.blocked]?.key },
        });
        if (res.ok) s.linksDone.push(`${link.blocker}|${link.blocked}`);
        else failures.push({ item: `link ${link.blocker} -> ${link.blocked}`, reason: res.error ?? 'failed' });
      });
      await store.setSeed(s);
    }
  }

  // 3. Move the items that are under way to "In Progress".
  if (!outOfTime() && !s.transitionsDone) {
    const moving = [...plan.epics, ...plan.issues].filter((spec) => spec.status !== 'todo' && s.created[spec.demoKey]);
    let moved = 0;
    await pool(moving, 5, async (spec) => {
      if (outOfTime()) return;
      const key = s.created[spec.demoKey]?.key as string;
      const wanted = spec.status === 'done' ? 'done' : 'indeterminate';
      const list = await jira<{ transitions?: Array<{ id?: string; to?: { statusCategory?: { key?: string } } }> }>('GET', `/rest/api/3/issue/${enc(key)}/transitions`);
      const transition = list.body?.transitions?.find((t) => t.to?.statusCategory?.key === wanted);
      if (!transition?.id) return;
      const res = await jira('POST', `/rest/api/3/issue/${enc(key)}/transitions`, { transition: { id: transition.id } });
      if (res.ok) moved += 1;
    });
    if (!outOfTime()) {
      s.transitionsDone = true;
      if (moved < moving.length) s.warnings.push(`${moving.length - moved} practice item(s) could not be moved to "In Progress" in this project's workflow.`);
      await store.setSeed(s);
    }
  }

  // 4. Confluence pages, tagged, and linked from the work they document.
  if (!outOfTime() && Object.keys(s.createdPages).length < plan.pages.length) {
    const settings = await store.getSettings();
    const space = s.spaceId && s.spaceKey ? { id: s.spaceId, key: s.spaceKey } : await pickSpace(args.spaceKey ?? settings.spaceKey, projectKey);
    if (!space) {
      if (!s.warnings.some((w) => w.includes('Confluence'))) s.warnings.push('No Confluence space could be read (Confluence may not be connected to this app), so no practice pages were created.');
    } else {
      s.spaceId = space.id;
      s.spaceKey = space.key;
      const todo = plan.pages.filter((page) => !s.createdPages[page.demoKey]);
      await pool(todo, 4, async (page) => {
        if (outOfTime()) return;
        const res = await confluence<{ id?: string; _links?: { webui?: string } }>('POST', '/wiki/api/v2/pages', {
          spaceId: space.id,
          status: 'current',
          title: page.title,
          body: { representation: 'storage', value: page.body },
        });
        if (!res.ok || !res.body?.id) {
          failures.push({ item: page.title, reason: res.error ?? 'Confluence did not return the new page.' });
          return;
        }
        const pageId = res.body.id;
        s.createdPages[page.demoKey] = pageId;
        s.pages[pageId] = page.overlay;
        await confluence('POST', `/wiki/api/v2/pages/${enc(pageId)}/properties`, { key: DEMO_LABEL, value: { demoKey: page.demoKey, createdBy: 'BlastRadius' } });
        const url = `${ctx.siteUrl}/wiki${res.body._links?.webui ?? `/spaces/${space.key}/pages/${pageId}`}`;
        for (const target of page.overlay.documents) {
          const issue = s.created[target];
          if (!issue) continue;
          await jira('POST', `/rest/api/3/issue/${enc(issue.key)}/remotelink`, {
            globalId: `${DEMO_LABEL}:page:${pageId}:${issue.id}`,
            relationship: 'documented by',
            object: { url, title: page.title },
          });
        }
      });
    }
    await store.setSeed(s);
  }

  const wantIssues = plan.epics.length + plan.issues.length;
  const haveIssues = Object.keys(s.created).length;
  const pagesDone = Object.keys(s.createdPages).length >= plan.pages.length || s.warnings.some((w) => w.includes('Confluence'));
  const complete = haveIssues >= wantIssues && s.transitionsDone && pagesDone && (s.linksDone.length >= plan.links.length || s.warnings.some((w) => w.includes('"Blocks"')));
  if (complete || (failures.length > 0 && !outOfTime())) {
    // Either everything exists, or what failed will keep failing: stop asking the user to retry.
    s.status = 'ready';
    if (failures.length > 0) s.warnings.push(`${failures.length} practice item(s) could not be created.`);
    await store.setSeed(s);
    await store.setLast(ctx.accountId, projectKey);
    return summarise(s, 'ready', failures.length ? `Practice org seeded in ${projectKey} with ${failures.length} item(s) missing.` : `Practice org seeded in ${projectKey}.`, failures);
  }
  await store.setSeed(s);
  return summarise(s, 'partial', `Seeding is ${haveIssues} of ${wantIssues} work items in. Run it again to finish.`, failures);
}

async function taggedIssueIds(projectKey: string): Promise<Set<string> | null> {
  const ids = new Set<string>();
  let token: string | undefined;
  for (let page = 0; page < 10; page++) {
    const res = await jira<{ issues?: Array<{ id?: string }>; nextPageToken?: string; isLast?: boolean }>('POST', '/rest/api/3/search/jql', {
      jql: `project = "${projectKey}" AND labels = "${DEMO_LABEL}"`,
      fields: ['labels'],
      maxResults: 100,
      ...(token ? { nextPageToken: token } : {}),
    });
    if (!res.ok || !res.body) return null;
    for (const issue of res.body.issues ?? []) if (issue.id) ids.add(issue.id);
    token = res.body.nextPageToken;
    if (!token || res.body.isLast) break;
  }
  return ids;
}

export async function resetDemoData(_ctx: Ctx, args: { projectKey: string }): Promise<ResetResult> {
  const deadline = Date.now() + TIME_LIMIT_MS;
  const outOfTime = (): boolean => Date.now() > deadline;
  const projectKey = args.projectKey;
  const result: ResetResult = {
    status: 'done',
    projectKey,
    message: '',
    deleted: { issues: 0, pages: 0 },
    alreadyGone: { issues: 0, pages: 0 },
    leftAlone: [],
    untrackedTagged: 0,
    failures: [],
  };
  const state = await store.getSeed(projectKey);
  if (!state) return { ...result, status: 'nothing_to_reset', message: `There is no practice data from BlastRadius in ${projectKey}.` };

  const tagged = await taggedIssueIds(projectKey);
  if (!tagged) {
    return { ...result, status: 'partial', message: 'Jira search is not available, so nothing was deleted. Try again.', failures: [{ item: 'search', reason: 'Could not list the tagged work items.' }] };
  }

  // Children before epics, so nothing is orphaned mid-way.
  const tracked: Array<{ demoKey: string | null; id: string; key: string; epic: boolean }> = [
    ...state.extraIssues.map((issue) => ({ demoKey: null, id: issue.id, key: issue.key, epic: false })),
    ...Object.entries(state.created).map(([demoKey, issue]) => ({ demoKey, id: issue.id, key: issue.key, epic: demoKey.startsWith('epic:') })),
  ].sort((a, b) => Number(a.epic) - Number(b.epic));
  const trackedIds = new Set(tracked.map((t) => t.id));
  result.untrackedTagged = [...tagged].filter((id) => !trackedIds.has(id)).length;

  const forget = (item: { demoKey: string | null; id: string }): void => {
    if (item.demoKey) delete state.created[item.demoKey];
    else state.extraIssues = state.extraIssues.filter((issue) => issue.id !== item.id);
    delete state.issues[item.id];
  };
  const removeIssues = async (items: typeof tracked): Promise<void> => {
    await pool(items, 5, async (item) => {
      if (outOfTime()) return;
      if (!tagged.has(item.id)) {
        // Either deleted by hand already, or somebody removed the label to keep it.
        const probe = await jira<{ fields?: { labels?: string[] } }>('GET', `/rest/api/3/issue/${enc(item.id)}?fields=labels`);
        if (probe.status === 404) result.alreadyGone.issues += 1;
        else result.leftAlone.push({ item: item.key, reason: `No longer labelled ${DEMO_LABEL}; left in place.` });
        forget(item);
        return;
      }
      const res = await jira('DELETE', `/rest/api/3/issue/${enc(item.id)}?deleteSubtasks=true`);
      if (res.ok) result.deleted.issues += 1;
      else if (res.status === 404) result.alreadyGone.issues += 1;
      else {
        result.failures.push({ item: item.key, reason: res.error ?? 'delete failed' });
        return;
      }
      forget(item);
    });
  };
  await removeIssues(tracked.filter((t) => !t.epic));
  if (!outOfTime()) await removeIssues(tracked.filter((t) => t.epic));
  await store.setSeed(state);

  const pageIds = [...state.extraPages, ...Object.values(state.createdPages)];
  await pool(pageIds, 4, async (pageId) => {
    if (outOfTime()) return;
    const forgetPage = (): void => {
      state.extraPages = state.extraPages.filter((id) => id !== pageId);
      for (const [demoKey, id] of Object.entries(state.createdPages)) if (id === pageId) delete state.createdPages[demoKey];
      delete state.pages[pageId];
    };
    const page = await confluence<{ title?: string; status?: string }>('GET', `/wiki/api/v2/pages/${enc(pageId)}`);
    if (page.status === 404 || page.body?.status === 'trashed') {
      result.alreadyGone.pages += 1;
      forgetPage();
      return;
    }
    if (!page.ok) {
      result.failures.push({ item: `page ${pageId}`, reason: page.error ?? 'could not read the page' });
      return;
    }
    const property = await confluence<{ results?: unknown[] }>('GET', `/wiki/api/v2/pages/${enc(pageId)}/properties?key=${enc(DEMO_LABEL)}`);
    const isTagged = (property.ok && (property.body?.results?.length ?? 0) > 0) || (page.body?.title ?? '').includes(`[${DEMO_LABEL}]`);
    if (!isTagged) {
      result.leftAlone.push({ item: page.body?.title ?? `page ${pageId}`, reason: `No longer tagged ${DEMO_LABEL}; left in place.` });
      forgetPage();
      return;
    }
    const res = await confluence('DELETE', `/wiki/api/v2/pages/${enc(pageId)}`);
    if (res.ok) result.deleted.pages += 1;
    else if (res.status === 404) result.alreadyGone.pages += 1;
    else {
      result.failures.push({ item: page.body?.title ?? `page ${pageId}`, reason: res.error ?? 'delete failed' });
      return;
    }
    forgetPage();
  });

  const remaining = Object.keys(state.created).length + state.extraIssues.length + Object.keys(state.createdPages).length + state.extraPages.length;
  if (remaining === 0) {
    await store.deleteSeed(projectKey);
    result.status = 'done';
    result.message = `Removed ${result.deleted.issues} work item(s) and ${result.deleted.pages} page(s) of practice data from ${projectKey}.`;
  } else {
    await store.setSeed(state);
    result.status = 'partial';
    result.message = `Removed ${result.deleted.issues} work item(s) and ${result.deleted.pages} page(s); ${remaining} item(s) remain. Run Reset again.`;
  }
  return result;
}
