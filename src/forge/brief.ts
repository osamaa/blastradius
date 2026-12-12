/**
 * Pure rendering of the "BlastRadius Executive Recovery Brief" as Confluence
 * storage format: scenario diff, ownership table, decision log. No I/O.
 */

import { DEMO_LABEL } from '../data/demo-org';
import type { Metrics } from '../engine/types';
import type { PlanRecord } from './store';

export const BRIEF_TITLE = 'BlastRadius Executive Recovery Brief';

export const esc = (value: unknown): string =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

export function briefTitle(plan: PlanRecord): string {
  const title = `${BRIEF_TITLE}: ${plan.title}`.slice(0, 200);
  return `${title} (${plan.id})${plan.demo ? ` [${DEMO_LABEL}]` : ''}`;
}

const METRIC_ROWS: Array<{ key: keyof Metrics; label: string; unit: string }> = [
  { key: 'shipConfidence', label: 'Ship Confidence', unit: ' / 100' },
  { key: 'projectedSlipDays', label: 'Projected slip', unit: ' working days' },
  { key: 'blockedItems', label: 'Blocked work items', unit: '' },
  { key: 'orphanedItems', label: 'Work items with no owner', unit: '' },
  { key: 'orphanedDocs', label: 'Pages with no active author', unit: '' },
  { key: 'atRiskGoals', label: 'Goals at risk', unit: '' },
  { key: 'spofCount', label: 'Single points of failure', unit: '' },
  { key: 'divergentDocs', label: 'Pages out of step with the work', unit: '' },
];

function link(label: string, url: string | null | undefined): string {
  return url ? `<a href="${esc(url)}">${esc(label)}</a>` : esc(label);
}

export function renderBrief(plan: PlanRecord, opts: { generatedAt: string; approverName: string | null; siteUrl: string }): string {
  const name = (id: string | null | undefined): string => (id ? (plan.names[id]?.label ?? 'Unknown') : 'Nobody');
  const item = (id: string): string => {
    const n = plan.names[id];
    if (!n) return esc(id);
    return n.key ? `${link(n.key, n.url)} ${esc(n.label)}` : link(n.label, n.url);
  };
  const status = (actionId: string, kind: 'reassign' | 'handover'): string => {
    const r = plan.results[kind][actionId];
    if (!r) return 'Proposed, not applied';
    if (r.outcome === 'done' || r.outcome === 'already_done') return `Applied ${esc(r.at.slice(0, 10))}${r.key ? ` (${link(r.key, r.url)})` : ''}`;
    return `${r.outcome === 'skipped' ? 'Skipped' : 'Failed'}: ${esc(r.detail)}`;
  };

  const m = plan.metrics;
  const diffRows = METRIC_ROWS.map(
    (row) => `<tr><td>${esc(row.label)}</td><td>${esc(m.baseline[row.key])}${row.unit}</td><td>${esc(m.shocked[row.key])}${row.unit}</td><td>${esc(m.healed[row.key])}${row.unit}</td></tr>`,
  ).join('');

  const ownership: string[] = [];
  const handovers: string[] = [];
  for (const action of plan.actions) {
    if (action.type === 'reassign_issue') {
      ownership.push(
        `<tr><td>${item(action.issueId)}</td><td>${esc(name(action.fromPersonId))}</td><td>${esc(name(action.toPersonId))}${action.role === 'owner' ? ' (owner)' : ''}</td>` +
          `<td>${esc(action.candidate.rationale)}${action.overloadsAssignee ? ' <strong>Over capacity.</strong>' : ''}</td><td>${status(action.id, 'reassign')}</td></tr>`,
      );
    } else if (action.type === 'split_task') {
      ownership.push(
        `<tr><td>${item(action.issueId)}</td><td>${esc(name(action.fromPersonId))}</td><td>${action.parts.map((part) => `${esc(name(part.personId))} (${esc(part.effortDays)}d)`).join(' + ')}</td>` +
          `<td>Split between two people: ${esc(action.summary)}</td><td>${status(action.id, 'reassign')}</td></tr>`,
      );
    } else if (action.type === 'doc_handoff') {
      ownership.push(
        `<tr><td>Page: ${item(action.docId)}</td><td>${esc(name(action.fromPersonId))}</td><td>${esc(name(action.toPersonId))}</td><td>${esc(action.candidate.rationale)}</td><td>Recommended; change the page owner in Confluence</td></tr>`,
      );
    } else {
      handovers.push(`<tr><td>${esc(action.title)}</td><td>${item(action.linkedIssueId)}</td><td>${esc(name(action.assigneeId))}</td><td>${esc(action.estimateDays)}d</td><td>${status(action.id, 'handover')}</td></tr>`);
    }
  }

  const decisions = plan.log.map((entry) => `<tr><td>${esc(entry.at.replace('T', ' ').slice(0, 16))} UTC</td><td>${esc(entry.event)}</td></tr>`).join('');
  const unresolved = plan.unresolved.length
    ? `<h2>What this plan does not fix</h2><ul>${plan.unresolved.map((u) => `<li>${item(u.nodeId)}: ${esc(u.reason)}</li>`).join('')}</ul>`
    : '';
  const notes = plan.notes.length ? `<h2>Caveats</h2><ul>${plan.notes.map((note) => `<li>${esc(note)}</li>`).join('')}</ul>` : '';
  const r = plan.recovery;

  return (
    (plan.demo ? `<p><strong>Practice data (${DEMO_LABEL}).</strong> This brief was produced on the BlastRadius practice org; "Reset Demo Data" removes it.</p>` : '') +
    `<p><strong>Scenario:</strong> ${esc(plan.title)}. <strong>Project:</strong> ${link(plan.projectKey, opts.siteUrl ? `${opts.siteUrl}/browse/${plan.projectKey}` : null)}. ` +
    `<strong>Prepared:</strong> ${esc(opts.generatedAt.slice(0, 10))}${opts.approverName ? ` by ${esc(opts.approverName)}` : ''}. Plan ${esc(plan.id)}.</p>` +
    `<p>Ship Confidence falls from <strong>${esc(r.shipConfidence.baseline)}</strong> to <strong>${esc(r.shipConfidence.shocked)}</strong> and the plan brings it back to <strong>${esc(r.shipConfidence.healed)}</strong>. ` +
    `Projected slip goes from ${esc(r.projectedSlipDays.shocked)} to ${esc(r.projectedSlipDays.healed)} working days. Every number below was computed by re-running the simulation, not estimated.</p>` +
    `<h2>Scenario diff</h2><table><tbody><tr><th>Measure</th><th>Before</th><th>After the shock</th><th>With this plan</th></tr>${diffRows}</tbody></table>` +
    `<h2>Ownership changes</h2>` +
    (ownership.length ? `<table><tbody><tr><th>Item</th><th>From</th><th>To</th><th>Why this person</th><th>Status</th></tr>${ownership.join('')}</tbody></table>` : '<p>No ownership changes are proposed.</p>') +
    (handovers.length ? `<h2>Handover tasks</h2><table><tbody><tr><th>Task</th><th>For</th><th>Assignee</th><th>Estimate</th><th>Status</th></tr>${handovers.join('')}</tbody></table>` : '') +
    unresolved +
    notes +
    `<h2>Decision log</h2><table><tbody><tr><th>When</th><th>What</th></tr>${decisions}</tbody></table>` +
    `<p><em>Generated by BlastRadius from Jira, Confluence and Teamwork Graph data. A person approved every change listed as applied.</em></p>`
  );
}
