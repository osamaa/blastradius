/**
 * Write-backs for an approved plan. Everything runs as the user who approved
 * it. Each function is idempotent (results are kept on the plan record, and
 * Jira is checked before it is changed) and returns one result per item, so a
 * partial failure is reported item by item instead of failing the lot.
 */

import { DEMO_LABEL } from '../data/demo-org';
import type { CreateHandoverTaskAction, PlanAction, ReassignIssueAction, SplitTaskAction } from '../engine/types';
import { bulletList, doc, paragraph, text, textDoc } from './adf';
import { briefTitle, renderBrief } from './brief';
import type { Ctx } from './context';
import { confluence, enc, jira, pool, rejectedFields } from './http';
import { store } from './store';
import type { ItemResult, PlanRecord } from './store';

const TIME_LIMIT_MS = 18_000;
export const HANDOVER_LABEL = 'blastradius-handover';

export interface WriteBackResult {
  planId: string;
  step: 'reassign' | 'handover' | 'brief';
  /** complete = every item has a final result; partial = time ran out, call again. */
  status: 'complete' | 'partial' | 'nothing_to_do';
  done: number;
  alreadyDone: number;
  skipped: number;
  failed: number;
  items: Array<{ actionId: string; item: string } & ItemResult>;
}

const now = (): string => new Date().toISOString();
const result = (outcome: ItemResult['outcome'], detail: string, extra?: Partial<ItemResult>): ItemResult => ({ ok: outcome === 'done' || outcome === 'already_done', outcome, detail, at: now(), ...extra });
const isFinal = (r: ItemResult | undefined): boolean => !!r && (r.outcome === 'done' || r.outcome === 'already_done');

function tally(planId: string, step: WriteBackResult['step'], items: WriteBackResult['items'], timedOut: boolean): WriteBackResult {
  const count = (outcome: ItemResult['outcome']): number => items.filter((i) => i.outcome === outcome).length;
  return {
    planId,
    step,
    status: items.length === 0 ? 'nothing_to_do' : timedOut ? 'partial' : 'complete',
    done: count('done'),
    alreadyDone: count('already_done'),
    skipped: count('skipped'),
    failed: count('failed'),
    items,
  };
}

const label = (plan: PlanRecord, id: string | null | undefined): string => (id ? (plan.names[id]?.label ?? 'Unknown') : 'Nobody');
const itemName = (plan: PlanRecord, id: string): string => {
  const n = plan.names[id];
  return n ? (n.key ? `${n.key} ${n.label}` : n.label) : id;
};
/** `epic:10042` / `issue:10042` -> `10042`. */
const jiraId = (nodeId: string): string | null => /^(?:epic|issue):(\d+)$/.exec(nodeId)?.[1] ?? null;

function reassignComment(plan: PlanRecord, action: ReassignIssueAction | SplitTaskAction, toName: string): ReturnType<typeof doc> {
  // `action.comment` is the engine's own explanation (who, why, which scenario). We add only the facts it lacks.
  const lines = [];
  if (action.type === 'reassign_issue') {
    lines.push([text(action.role === 'owner' ? 'Accountable owner: ' : 'Assignee: ', true), text(`${label(plan, action.fromPersonId)} -> ${toName}`)]);
    if (action.effortDaysBefore > 0) lines.push([text('Effort: ', true), text(`${action.effortDaysBefore} days of work left, ${action.effortDaysAfter} including ramp-up (x${action.rampUpFactor}).`)]);
    if (action.overloadsAssignee) lines.push([text('Caution: ', true), text('nobody had room for this; it takes the new owner over capacity.')]);
  } else {
    lines.push([text('Parts: ', true), text(action.parts.map((part) => `${label(plan, part.personId)} takes ${part.effortDays} days ("${part.title}")`).join('; '))]);
  }
  lines.push([text('Predicted effect of the whole plan: ', true), text(`Ship Confidence ${plan.recovery.shipConfidence.shocked} -> ${plan.recovery.shipConfidence.healed}, slip ${plan.recovery.projectedSlipDays.shocked} -> ${plan.recovery.projectedSlipDays.healed} working days.`)]);
  lines.push([text('Plan: ', true), text(`${plan.id} ("${plan.title}"), approved in BlastRadius.`)]);
  return doc(...String(action.comment).split(/\n+/).filter(Boolean).map((line) => paragraph(text(line))), bulletList(lines));
}

/** Reassign the work items of a plan and leave a structured context comment on each. */
export async function applyReassignments(ctx: Ctx, planId: string, only?: readonly string[] | null): Promise<WriteBackResult | { error: string }> {
  const deadline = Date.now() + TIME_LIMIT_MS;
  const plan = await store.getPlan(planId);
  if (!plan) return { error: `Plan ${planId} was not found. Propose the plan again.` };
  const wanted = plan.actions.filter((a): a is ReassignIssueAction | SplitTaskAction => (a.type === 'reassign_issue' || a.type === 'split_task') && (!only || only.includes(a.id)));
  const items: WriteBackResult['items'] = [];
  let timedOut = false;

  await pool(wanted, 4, async (action) => {
    const name = itemName(plan, action.issueId);
    const previous = plan.results.reassign[action.id];
    if (isFinal(previous)) {
      items.push({ actionId: action.id, item: name, ...(previous as ItemResult), outcome: 'already_done', detail: `Already applied on ${(previous as ItemResult).at.slice(0, 10)}.` });
      return;
    }
    if (Date.now() > deadline) {
      timedOut = true;
      return;
    }
    const issueId = jiraId(action.issueId);
    const toPerson = action.type === 'reassign_issue' ? action.toPersonId : (action.parts[0]?.personId ?? '');
    const target = plan.names[toPerson];
    let r: ItemResult;
    if (!issueId) r = result('skipped', 'Not a Jira work item.');
    else if (!target?.accountId) r = result('skipped', `${label(plan, toPerson)} is a practice-only person with no Jira account, so Jira was not changed.`);
    else {
      const current = await jira<{ key?: string; fields?: { assignee?: { accountId?: string } | null } }>('GET', `/rest/api/3/issue/${enc(issueId)}?fields=assignee`);
      if (!current.ok) r = result('failed', `Could not read the work item (${current.error}).`);
      else {
        const key = current.body?.key ?? plan.names[action.issueId]?.key ?? null;
        const url = key && ctx.siteUrl ? `${ctx.siteUrl}/browse/${key}` : null;
        const same = current.body?.fields?.assignee?.accountId === target.accountId;
        const assign = same ? null : await jira('PUT', `/rest/api/3/issue/${enc(issueId)}/assignee`, { accountId: target.accountId });
        if (assign && !assign.ok) r = result('failed', `Jira refused the assignment (${assign.error}).`, { key, url });
        else {
          const comment = await jira('POST', `/rest/api/3/issue/${enc(issueId)}/comment`, { body: reassignComment(plan, action, target.label) });
          r = comment.ok
            ? result('done', `${same ? 'Already assigned to' : 'Assigned to'} ${target.label}; context comment added.`, { key, url })
            : result('failed', `Assigned to ${target.label}, but the comment failed (${comment.error}). Run again to add it.`, { key, url });
        }
      }
    }
    plan.results.reassign[action.id] = r;
    items.push({ actionId: action.id, item: name, ...r });
  });

  const changed = items.filter((i) => i.outcome === 'done').length;
  if (changed > 0) plan.log.push({ at: now(), by: ctx.accountId, event: `Reassignments applied: ${changed} work item(s).` });
  await store.setPlan(plan);
  return tally(planId, 'reassign', items, timedOut);
}

async function relatesLinkType(): Promise<string | null> {
  const types = await jira<{ issueLinkTypes?: Array<{ name?: string }> }>('GET', '/rest/api/3/issueLinkType');
  const all = types.body?.issueLinkTypes ?? [];
  return (all.find((t) => /^relates$/i.test(t.name ?? '')) ?? all.find((t) => /relat/i.test(t.name ?? '')))?.name ?? null;
}

async function createTask(args: { projectKey: string; summary: string; description: string; labels: string[]; assigneeAccountId: string | null }): Promise<{ id: string; key: string } | { error: string }> {
  const types = await jira<{ issueTypes?: Array<{ id?: string; name?: string; hierarchyLevel?: number; subtask?: boolean }> }>('GET', `/rest/api/3/issue/createmeta/${enc(args.projectKey)}/issuetypes`);
  const level0 = (types.body?.issueTypes ?? []).filter((t) => (t.hierarchyLevel ?? 0) === 0 && !t.subtask && t.id);
  const type = level0.find((t) => /^task$/i.test(t.name ?? '')) ?? level0[0];
  if (!type?.id) return { error: `No task type is available in ${args.projectKey} (${types.error ?? 'none found'}).` };
  const fields: Record<string, unknown> = {
    project: { key: args.projectKey },
    issuetype: { id: type.id },
    summary: args.summary.slice(0, 250),
    description: textDoc(args.description),
    labels: args.labels,
  };
  if (args.assigneeAccountId) fields.assignee = { accountId: args.assigneeAccountId };
  let res = await jira<{ id?: string; key?: string }>('POST', '/rest/api/3/issue', { fields });
  if (res.status === 400) {
    const bad = rejectedFields(res.body).filter((field) => ['labels', 'assignee', 'description'].includes(field));
    if (bad.length > 0) {
      for (const field of bad) delete fields[field];
      res = await jira<{ id?: string; key?: string }>('POST', '/rest/api/3/issue', { fields });
    }
  }
  if (!res.ok || !res.body?.id || !res.body.key) return { error: res.error ?? 'Jira did not return the new task.' };
  return { id: res.body.id, key: res.body.key };
}

/** Create the handover / mitigation tasks of a plan, each linked to the work item it supports. */
export async function createHandoverTasks(ctx: Ctx, planId: string, only?: readonly string[] | null): Promise<WriteBackResult | { error: string }> {
  const deadline = Date.now() + TIME_LIMIT_MS;
  const plan = await store.getPlan(planId);
  if (!plan) return { error: `Plan ${planId} was not found. Propose the plan again.` };
  type Job = { id: string; title: string; description: string; labels: string[]; assignee: string; linked: string };
  const jobs: Job[] = [];
  for (const action of plan.actions as PlanAction[]) {
    if (only && !only.includes(action.id)) continue;
    if (action.type === 'create_handover_task') {
      const a: CreateHandoverTaskAction = action;
      jobs.push({ id: a.id, title: a.title, description: a.description, labels: a.labels, assignee: a.assigneeId, linked: a.linkedIssueId });
    } else if (action.type === 'split_task') {
      // The second half of a split is new work for the second person.
      action.parts.slice(1).forEach((part, index) => {
        jobs.push({
          id: `${action.id}#part${index + 2}`,
          title: part.title,
          description: `Second part of a task split by BlastRadius (${part.effortDays} days). ${action.comment}`,
          labels: ['blastradius-split'],
          assignee: part.personId,
          linked: action.issueId,
        });
      });
    }
  }
  const items: WriteBackResult['items'] = [];
  let timedOut = false;
  const linkType = jobs.length > 0 ? await relatesLinkType() : null;
  const seed = plan.demo ? await store.getSeed(plan.projectKey) : null;

  await pool(jobs, 4, async (job) => {
    const previous = plan.results.handover[job.id];
    if (isFinal(previous)) {
      items.push({ actionId: job.id, item: job.title, ...(previous as ItemResult), outcome: 'already_done', detail: `Already created as ${(previous as ItemResult).key ?? 'a task'}.` });
      return;
    }
    if (Date.now() > deadline) {
      timedOut = true;
      return;
    }
    const assignee = plan.names[job.assignee];
    const linked = plan.names[job.linked];
    const labels = [...new Set([...job.labels, HANDOVER_LABEL, ...(plan.demo ? [DEMO_LABEL] : [])].map((l) => l.replace(/\s+/g, '-')).filter(Boolean))];
    const description = `${job.description}\n\nPlan ${plan.id} ("${plan.title}").${linked?.key ? ` Supports ${linked.key}.` : ''}${!assignee?.accountId ? `\n\nMeant for ${label(plan, job.assignee)}, a practice-only person with no Jira account, so it is unassigned.` : ''}`;
    const created = await createTask({ projectKey: plan.projectKey, summary: job.title, description, labels, assigneeAccountId: assignee?.accountId ?? null });
    let r: ItemResult;
    if ('error' in created) r = result('failed', created.error);
    else {
      const url = ctx.siteUrl ? `${ctx.siteUrl}/browse/${created.key}` : null;
      let detail = `Created ${created.key}${assignee?.accountId ? ` for ${assignee.label}` : ' (unassigned)'}`;
      const linkedId = jiraId(job.linked);
      if (linkedId && linkType) {
        const link = await jira('POST', '/rest/api/3/issueLink', { type: { name: linkType }, inwardIssue: { key: created.key }, outwardIssue: { id: linkedId } });
        detail += link.ok ? `, linked to ${linked?.key ?? 'its work item'}.` : `; the link to ${linked?.key ?? 'its work item'} failed (${link.error}).`;
      } else detail += '.';
      r = result('done', detail, { key: created.key, url });
      if (seed) seed.extraIssues.push(created);
    }
    plan.results.handover[job.id] = r;
    items.push({ actionId: job.id, item: job.title, ...r });
  });

  const made = items.filter((i) => i.outcome === 'done').length;
  if (made > 0) plan.log.push({ at: now(), by: ctx.accountId, event: `Handover tasks created: ${made}.` });
  if (seed && made > 0) await store.setSeed(seed);
  await store.setPlan(plan);
  return tally(planId, 'handover', items, timedOut);
}

/** Publish (or refresh) the Executive Recovery Brief page for a plan. */
export async function publishRecoveryBrief(ctx: Ctx, planId: string, spaceKey?: string | null): Promise<WriteBackResult | { error: string }> {
  const plan = await store.getPlan(planId);
  if (!plan) return { error: `Plan ${planId} was not found. Propose the plan again.` };
  const me = await jira<{ displayName?: string }>('GET', '/rest/api/3/myself');
  const title = briefTitle(plan);
  const existingId = plan.results.brief?.pageId ?? null;
  const finish = async (r: ItemResult & { pageId?: string | null }): Promise<WriteBackResult> => {
    plan.results.brief = r;
    await store.setPlan(plan);
    return tally(planId, 'brief', [{ actionId: 'brief', item: title, ...r }], false);
  };

  // The log entry is written first so the page it produces already contains it.
  const refreshing = !!existingId;
  plan.log.push({ at: now(), by: ctx.accountId, event: refreshing ? 'Recovery brief refreshed.' : 'Recovery brief published.' });
  const body = renderBrief(plan, { generatedAt: now(), approverName: me.body?.displayName ?? null, siteUrl: ctx.siteUrl });

  if (existingId) {
    const current = await confluence<{ version?: { number?: number }; status?: string; _links?: { webui?: string } }>('GET', `/wiki/api/v2/pages/${enc(existingId)}`);
    if (current.ok && current.body?.status !== 'trashed') {
      const update = await confluence<{ _links?: { webui?: string } }>('PUT', `/wiki/api/v2/pages/${enc(existingId)}`, {
        id: existingId,
        status: 'current',
        title,
        body: { representation: 'storage', value: body },
        version: { number: (current.body?.version?.number ?? 1) + 1, message: 'Refreshed by BlastRadius' },
      });
      const url = `${ctx.siteUrl}/wiki${update.body?._links?.webui ?? current.body?._links?.webui ?? ''}`;
      if (update.ok) return finish({ ...result('done', 'The existing brief was updated with the latest results.', { key: existingId, url }), pageId: existingId });
      plan.log.pop();
      return finish({ ...result('failed', `Could not update the brief (${update.error}).`, { key: existingId, url }), pageId: existingId });
    }
    // The page was deleted: fall through and publish a new one.
  }

  const seed = plan.demo ? await store.getSeed(plan.projectKey) : null;
  const settings = await store.getSettings();
  const candidates = [spaceKey, settings.spaceKey, seed?.spaceKey, plan.projectKey].filter((k): k is string => typeof k === 'string' && k.length > 0);
  let space: { id: string; key: string } | null = null;
  for (const key of candidates) {
    const res = await confluence<{ results?: Array<{ id?: string; key?: string }> }>('GET', `/wiki/api/v2/spaces?keys=${enc(key)}`);
    const hit = res.body?.results?.[0];
    if (res.ok && hit?.id && hit.key) {
      space = { id: hit.id, key: hit.key };
      break;
    }
    if (key === spaceKey) {
      plan.log.pop();
      return finish(result('failed', `Confluence space "${spaceKey}" was not found or you cannot see it.`));
    }
  }
  if (!space) {
    const all = await confluence<{ results?: Array<{ id?: string; key?: string }> }>('GET', '/wiki/api/v2/spaces?limit=50&type=global');
    const first = all.body?.results?.find((s) => s.id && s.key);
    if (all.ok && first?.id && first.key) space = { id: first.id, key: first.key };
  }
  if (!space) {
    plan.log.pop();
    return finish(result('failed', 'No Confluence space is available. Connect Confluence to BlastRadius, or name a space.'));
  }

  const created = await confluence<{ id?: string; _links?: { webui?: string } }>('POST', '/wiki/api/v2/pages', { spaceId: space.id, status: 'current', title, body: { representation: 'storage', value: body } });
  if (!created.ok || !created.body?.id) {
    plan.log.pop();
    return finish(result('failed', `Confluence refused the page (${created.error}).`));
  }
  const pageId = created.body.id;
  if (plan.demo) {
    await confluence('POST', `/wiki/api/v2/pages/${enc(pageId)}/properties`, { key: DEMO_LABEL, value: { planId: plan.id, createdBy: 'BlastRadius' } });
    if (seed) {
      seed.extraPages.push(pageId);
      await store.setSeed(seed);
    }
  }
  const url = `${ctx.siteUrl}/wiki${created.body._links?.webui ?? `/spaces/${space.key}/pages/${pageId}`}`;
  return finish({ ...result('done', `Published in space ${space.key}.`, { key: pageId, url }), pageId });
}
