/**
 * The rescue plan: what `proposeRebalance` returned, with a checkbox per action.
 * Ticking actions on or off re-runs the engine (`evaluatePlan`) so the Healed
 * numbers always describe exactly the subset a human approved. The three Apply
 * buttons are the write-backs; each shows precisely what will change and waits
 * for a second, explicit confirmation.
 */

import { useEffect, useMemo, useState } from 'react';
import { CANDIDATE_WEIGHTS } from '../../../src/engine';
import type { CandidateBreakdown, CandidateScore, NodeId, PlanAction } from '../../../src/engine';
import type { ApplyKind, ApplyResult } from '../data/types';
import { Dialog, Meter } from '../design/components';
import { Icon } from '../design/icons';
import { BRIEF_TITLE, buildBrief, days, groupPlan, nodeTitle, percent, plural, writeBackOf, type WriteBack } from '../model/derive';
import { useStudioModel } from './useStudio';

const SIGNALS: Array<{ key: keyof CandidateBreakdown; label: string }> = [
  { key: 'docContribution', label: 'Wrote the linked pages' },
  { key: 'epicExperience', label: 'Worked on the same epic' },
  { key: 'domainExperience', label: 'Same project and component' },
  { key: 'sameTeam', label: 'On the owning team' },
  { key: 'headroom', label: 'Free capacity' },
];

const REASON_WORD: Record<string, string> = {
  orphaned: 'Has no owner',
  stalled: 'Owner is away',
  critical_path: 'On the critical path',
  owner_lost: 'Lost its owner',
};

function CandidateCard({ candidate, name, lead }: { candidate: CandidateScore; name: string; lead?: string }) {
  return (
    <div className="br-candidate">
      <div className="br-candidate__head">
        <span className="br-candidate__name">
          {lead ? <span className="br-subtlest">{lead} </span> : null}
          {name}
        </span>
        <span className="br-candidate__score br-num" title="Backup score out of 100">
          {candidate.score}
        </span>
      </div>
      <p className="br-candidate__why">{candidate.rationale}</p>
    </div>
  );
}

function Breakdown({ candidate }: { candidate: CandidateScore }) {
  return (
    <ul className="br-breakdown">
      {SIGNALS.map((signal) => (
        <li key={signal.key}>
          <span>{signal.label}</span>
          <Meter value={candidate.breakdown[signal.key] * 100} />
          <span className="br-num br-muted" title={`Weight ${percent(CANDIDATE_WEIGHTS[signal.key])}`}>
            {percent(candidate.breakdown[signal.key])}
          </span>
        </li>
      ))}
      <li className="br-breakdown__foot">
        Ramp-up ×{candidate.rampUpFactor} · {candidate.fits ? 'fits in their free capacity' : 'does not fully fit in their free capacity'} ({days(candidate.headroomEffortDays)}d free)
      </li>
    </ul>
  );
}

function ActionDetails({ action, name }: { action: PlanAction; name: (id: NodeId | null) => string }) {
  if (action.type === 'reassign_issue' || action.type === 'doc_handoff') {
    return (
      <>
        <CandidateCard candidate={action.candidate} name={name(action.toPersonId)} />
        <details className="br-more">
          <summary>Score breakdown{action.alternatives.length > 0 ? ` and ${plural(action.alternatives.length, 'alternative')}` : ''}</summary>
          <Breakdown candidate={action.candidate} />
          {action.alternatives.length > 0 ? (
            <>
              <div className="br-eyebrow br-more__label">Why not someone else?</div>
              {action.alternatives.map((alt) => (
                <CandidateCard key={alt.personId} candidate={alt} name={name(alt.personId)} />
              ))}
            </>
          ) : null}
        </details>
      </>
    );
  }
  if (action.type === 'split_task') {
    return (
      <>
        {action.parts.map((part) =>
          part.candidate ? (
            <CandidateCard key={part.nodeId} candidate={part.candidate} name={name(part.personId)} lead={`${days(part.effortDays)}d to`} />
          ) : (
            <div key={part.nodeId} className="br-candidate">
              <div className="br-candidate__head">
                <span className="br-candidate__name">
                  <span className="br-subtlest">{days(part.effortDays)}d stays with </span>
                  {name(part.personId)}
                </span>
              </div>
            </div>
          ),
        )}
        {action.parts.some((p) => p.candidate) ? (
          <details className="br-more">
            <summary>Score breakdown</summary>
            {action.parts.map((part) => (part.candidate ? <Breakdown key={part.nodeId} candidate={part.candidate} /> : null))}
          </details>
        ) : null}
      </>
    );
  }
  return null;
}

function metaOf(action: PlanAction): string[] {
  if (action.type === 'reassign_issue') {
    const out = [action.role === 'owner' ? 'New accountable owner' : (REASON_WORD[action.reason] ?? 'Reassign')];
    if (action.role === 'assignee') out.push(`Effort ${days(action.effortDaysBefore)}d → ${days(action.effortDaysAfter)}d with ramp-up`);
    if (action.overloadsAssignee) out.push('Overloads the new assignee');
    return out;
  }
  if (action.type === 'split_task') return [REASON_WORD[action.reason] ?? 'Split', `Split in ${action.parts.length}`];
  if (action.type === 'doc_handoff') return ['Page has no active contributor'];
  return [`Estimate ${days(action.estimateDays)}d`];
}

interface ApplyState {
  status: 'idle' | 'working' | 'done' | 'error';
  result: ApplyResult | null;
  error: string | null;
}
const IDLE: ApplyState = { status: 'idle', result: null, error: null };

export function PlanTab({ onAskRebalance }: { onAskRebalance: () => void }) {
  const model = useStudioModel();
  const { plan, result, graph, healed } = model;
  const [confirm, setConfirm] = useState<ApplyKind | null>(null);
  const [applied, setApplied] = useState<Record<ApplyKind, ApplyState>>({ reassign: IDLE, handover: IDLE, brief: IDLE });

  useEffect(() => {
    setApplied({ reassign: IDLE, handover: IDLE, brief: IDLE });
    setConfirm(null);
  }, [plan]);

  const name = (id: NodeId | null): string => (id ? nodeTitle(model.nodes.get(id)) : 'Nobody');
  const groups = useMemo(() => (plan ? groupPlan(plan) : []), [plan]);
  const selected = useMemo(() => new Set(model.selectedActions), [model.selectedActions]);
  const writeBack: WriteBack | null = useMemo(
    () => (graph && plan ? writeBackOf(graph, plan, model.selectedActions) : null),
    [graph, plan, model.selectedActions],
  );

  if (!result) {
    return (
      <div className="br-tab">
        <div className="br-state">
          <span className="br-state__icon br-subtlest">
            <Icon name="heal" size={28} />
          </span>
          <h3 className="br-state__title">No damage to repair</h3>
          <p className="br-state__body">Break something first. The rescue plan is built for a specific shock.</p>
        </div>
      </div>
    );
  }

  if (model.planStatus !== 'ready' || !plan || !healed || !writeBack) {
    return (
      <div className="br-tab">
        <div className="br-state" data-testid="plan-empty">
          <span className="br-state__icon br-tone-good">
            <Icon name="heal" size={28} />
          </span>
          <h3 className="br-state__title">{model.planStatus === 'computing' ? 'Searching for the least-damage plan' : 'Repair the damage'}</h3>
          <p className="br-state__body">
            Rebalance ranks backup owners on evidence in the graph: who wrote the linked pages, who has worked on the same epic, who is on the owning team and who has free capacity. Then it re-runs the simulation to
            measure what the plan wins back.
          </p>
          {model.planStatus === 'computing' ? (
            <span className="br-spinner" role="status" aria-label="Computing the rescue plan" />
          ) : (
            <div className="br-state__actions">
              <button type="button" className="br-btn br-btn--primary" onClick={model.requestPlan} data-testid="propose-plan">
                <Icon name="heal" /> Propose rescue plan
              </button>
              <button type="button" className="br-btn br-btn--outline" onClick={onAskRebalance} data-testid="ask-rebalance">
                <Icon name="chat" /> Ask @Rebalance in Rovo
              </button>
            </div>
          )}
        </div>
      </div>
    );
  }

  const m = { b: result.baseline.metrics, s: result.shocked.metrics, h: healed.metrics };
  const lost = m.b.shipConfidence - m.s.shipConfidence;
  const wonBack = lost > 0 ? (m.h.shipConfidence - m.s.shipConfidence) / lost : 1;
  const total = plan.actions.length;
  const approvedCount = model.selectedActions.length;

  const run = async (kind: ApplyKind): Promise<void> => {
    if (!model.data || !graph || !model.envelope) return;
    setConfirm(null);
    setApplied((prev) => ({ ...prev, [kind]: { status: 'working', result: null, error: null } }));
    try {
      const planContext = { shocks: model.shocks, scenarioName: model.scenarioName, approvedActionIds: model.selectedActions };
      let outcome: ApplyResult;
      if (kind === 'reassign') outcome = await model.data.applyReassignments(model.scope, writeBack.reassign, writeBack.docHandoffs, planContext);
      else if (kind === 'handover') outcome = await model.data.createHandoverTasks(model.scope, writeBack.handover, planContext);
      else {
        outcome = await model.data.publishRecoveryBrief(
          model.scope,
          buildBrief({ graph, origin: model.envelope.provenance.origin, result, plan, selected: model.selectedActions, healed, generatedAt: new Date().toISOString() }),
          planContext,
        );
      }
      setApplied((prev) => ({ ...prev, [kind]: { status: outcome.ok ? 'done' : 'error', result: outcome, error: outcome.ok ? null : outcome.summary } }));
    } catch (e) {
      setApplied((prev) => ({ ...prev, [kind]: { status: 'error', result: null, error: e instanceof Error ? e.message : 'The change could not be applied.' } }));
    }
  };

  const local = model.data?.mode === 'local';
  const applyRows: Array<{ kind: ApplyKind; label: string; count: number; unit: string; hint: string }> = [
    {
      kind: 'reassign',
      label: 'Reassign issues',
      count: writeBack.reassign.length + writeBack.docHandoffs.length,
      unit: 'change',
      hint: 'Changes the assignee in Jira and adds the context comment.',
    },
    { kind: 'handover', label: 'Create handover tasks', count: writeBack.handover.length, unit: 'task', hint: 'Creates linked Jira tasks for the new owners.' },
    { kind: 'brief', label: 'Publish recovery brief', count: 1, unit: 'page', hint: `Publishes the "${BRIEF_TITLE}" page in Confluence.` },
  ];

  return (
    <div className="br-tab" data-testid="plan-tab">
      <section className="br-recovery">
        <div className="br-eyebrow">Predicted recovery, {approvedCount === total ? 'full plan' : `${approvedCount} of ${total} actions approved`}</div>
        <div className="br-recovery__grid">
          <div className="br-recovery__stat">
            <div className="br-recovery__label">Ship Confidence</div>
            <div className="br-recovery__value br-num">
              <span className="br-recovery__from">{m.s.shipConfidence}</span>
              <Icon name="arrowRight" />
              <span className="br-recovery__to" data-testid="plan-confidence" data-value={m.h.shipConfidence}>
                {m.h.shipConfidence}
              </span>
            </div>
            <div className="br-subtlest br-num">before the shock: {m.b.shipConfidence}</div>
          </div>
          <div className="br-recovery__stat">
            <div className="br-recovery__label">Projected slip</div>
            <div className="br-recovery__value br-num">
              <span className="br-recovery__from">{m.s.projectedSlipDays}d</span>
              <Icon name="arrowRight" />
              <span className="br-recovery__to" data-testid="plan-slip" data-value={m.h.projectedSlipDays}>
                {m.h.projectedSlipDays}d
              </span>
            </div>
            <div className="br-subtlest br-num">before the shock: {m.b.projectedSlipDays}d</div>
          </div>
        </div>
        <p className="br-muted br-recovery__note">
          {lost > 0 ? `Wins back ${percent(Math.max(0, wonBack))} of the lost Ship Confidence.` : 'No Ship Confidence was lost.'} Measured by applying the approved actions to a copy of the graph and re-running the
          simulation ({plural(plan.evaluations, 'candidate plan')} evaluated).
        </p>
      </section>

      <section className="br-block">
        <div className="br-block__head">
          <h3 className="br-block__title">Actions</h3>
          <div className="br-block__tools">
            <button type="button" className="br-btn br-btn--subtle br-btn--sm" onClick={() => model.setAllActions(true)}>
              Approve all
            </button>
            <button type="button" className="br-btn br-btn--subtle br-btn--sm" onClick={() => model.setAllActions(false)}>
              None
            </button>
          </div>
        </div>
        {groups.length === 0 ? <p className="br-block__empty">The engine found nothing it could improve with a reassignment for this shock.</p> : null}
        <ul className="br-actions">
          {groups.map((group) => {
            const on = selected.has(group.main.id);
            return (
              <li key={group.main.id} className={`br-action${on ? '' : ' is-off'}`} data-testid={`action-${group.main.id}`}>
                <label className="br-action__main">
                  <input
                    type="checkbox"
                    className="br-check"
                    checked={!model.declined.has(group.main.id)}
                    onChange={() => model.toggleAction(group.main.id)}
                    data-testid={`approve-${group.main.id}`}
                  />
                  <span className="br-action__summary">{group.main.summary}</span>
                </label>
                <div className="br-action__meta">
                  {metaOf(group.main).map((text) => (
                    <span key={text} className="br-badge br-badge--outline">
                      {text}
                    </span>
                  ))}
                </div>
                <div className="br-action__body">
                  <ActionDetails action={group.main} name={name} />
                </div>
                {group.followUps.map((follow) => (
                  <label key={follow.id} className="br-action__follow">
                    <input
                      type="checkbox"
                      className="br-check"
                      checked={on && !model.declined.has(follow.id)}
                      disabled={!on}
                      onChange={() => model.toggleAction(follow.id)}
                    />
                    <span>
                      {follow.summary}
                      <span className="br-subtlest"> {metaOf(follow).join(' · ')}</span>
                    </span>
                  </label>
                ))}
              </li>
            );
          })}
        </ul>
      </section>

      {plan.notes.length > 0 || plan.unresolved.length > 0 ? (
        <section className="br-block">
          <h3 className="br-block__title">What the plan does not fix</h3>
          <ul className="br-bullets br-caveats">
            {plan.unresolved.map((u) => (
              <li key={u.nodeId}>
                <strong>{nodeTitle(model.nodes.get(u.nodeId))}:</strong> {u.reason}
              </li>
            ))}
            {plan.notes.map((note, i) => (
              <li key={i}>{note}</li>
            ))}
          </ul>
        </section>
      ) : null}

      <section className="br-block br-apply">
        <h3 className="br-block__title">Apply the approved actions</h3>
        {local ? (
          <p className="br-apply__local">
            <Icon name="info" /> Local preview: these buttons show what would be written. Nothing leaves this browser.
          </p>
        ) : null}
        <ul className="br-apply__list">
          {applyRows.map((row) => {
            const state = applied[row.kind];
            return (
              <li key={row.kind} className="br-apply__row" data-testid={`apply-${row.kind}`} data-status={state.status}>
                <div className="br-apply__text">
                  <div className="br-apply__label">{row.label}</div>
                  <div className="br-subtlest">{row.hint}</div>
                </div>
                <button
                  type="button"
                  className={`br-btn ${state.status === 'done' ? 'br-btn--outline' : 'br-btn--primary'}`}
                  disabled={row.count === 0 || state.status === 'working'}
                  onClick={() => setConfirm(row.kind)}
                >
                  {state.status === 'working' ? <span className="br-spinner" /> : null}
                  {state.status === 'done' ? 'Apply again' : `Apply ${row.kind === 'brief' ? '' : `${row.count} `}${row.kind === 'brief' ? 'brief' : row.count === 1 ? row.unit : `${row.unit}s`}`}
                </button>
                {state.status === 'done' && state.result ? (
                  <div className="br-apply__result br-apply__result--ok" role="status">
                    <div className="br-apply__summary">
                      <Icon name="check" /> {state.result.summary}
                    </div>
                    <ul className="br-apply__items">
                      {state.result.items.map((item, i) => (
                        <li key={i} data-status={item.status}>
                          <span className={`br-badge ${item.status === 'done' ? 'br-badge--success' : item.status === 'skipped' ? 'br-badge--outline' : 'br-badge--danger'}`}>
                            {state.result!.simulated && item.status === 'done' ? 'simulated' : item.status}
                          </span>
                          <span>
                            {item.url ? (
                              <a href={item.url} target="_blank" rel="noreferrer">
                                {item.title}
                              </a>
                            ) : (
                              item.title
                            )}
                            {item.detail ? <span className="br-subtlest"> {item.detail}</span> : null}
                          </span>
                        </li>
                      ))}
                    </ul>
                    {!state.result.simulated ? (
                      <button type="button" className="br-btn br-btn--outline br-btn--sm" onClick={() => void model.reload({ refresh: true })}>
                        <Icon name="reset" /> Reload the graph
                      </button>
                    ) : null}
                  </div>
                ) : null}
                {state.status === 'error' ? (
                  <div className="br-apply__result br-apply__result--bad" role="alert">
                    <div className="br-apply__summary">
                      <Icon name="warning" /> {state.error ?? 'The change could not be applied.'}
                    </div>
                    {state.result ? (
                      <ul className="br-apply__items">
                        {state.result.items.map((item, i) => (
                          <li key={i}>
                            <span className={`br-badge ${item.status === 'done' ? 'br-badge--success' : item.status === 'skipped' ? 'br-badge--outline' : 'br-badge--danger'}`}>{item.status}</span>
                            <span>
                              {item.title}
                              {item.detail ? <span className="br-subtlest"> {item.detail}</span> : null}
                            </span>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
        <button type="button" className="br-btn br-btn--outline br-apply__rovo" onClick={onAskRebalance} data-testid="ask-rebalance">
          <Icon name="chat" /> Ask @Rebalance in Rovo
        </button>
      </section>

      {confirm ? (
        <Dialog
          title={confirm === 'reassign' ? 'Reassign these work items?' : confirm === 'handover' ? 'Create these handover tasks?' : 'Publish the recovery brief?'}
          eyebrow={local ? 'Local preview: nothing will be written' : 'This changes real work'}
          onClose={() => setConfirm(null)}
          testId="apply-confirm"
          footer={
            <>
              <button type="button" className="br-btn br-btn--subtle" onClick={() => setConfirm(null)}>
                Cancel
              </button>
              <button type="button" className="br-btn br-btn--primary" data-autofocus onClick={() => void run(confirm)} data-testid="apply-confirm-yes">
                {local ? 'Simulate it' : confirm === 'brief' ? 'Publish' : 'Apply'}
              </button>
            </>
          }
        >
          {confirm === 'reassign' ? (
            <>
              <p className="br-muted">Exactly these changes{local ? ' would be' : ' will be'} made in Jira and Confluence. Each work item gets a comment explaining why.</p>
              <ul className="br-confirm">
                {writeBack.reassign.map((item) => (
                  <li key={item.actionId}>
                    <span className="br-num br-confirm__key">{item.issueKey ?? 'Item'}</span>
                    <span>
                      <strong>{item.issueTitle}</strong>
                      <br />
                      {item.kind === 'split'
                        ? `Split: ${item.to.map((p) => `${p.personName} (${days(p.effortDays)}d)`).join(' and ')}`
                        : `${item.fromPersonName ?? 'Nobody'} → ${item.to[0]?.personName}${item.role === 'owner' ? ' (owner)' : ''}`}
                    </span>
                  </li>
                ))}
                {writeBack.docHandoffs.map((doc) => (
                  <li key={doc.actionId}>
                    <span className="br-confirm__key">Page</span>
                    <span>
                      <strong>{doc.docTitle}</strong>
                      <br />
                      New owner: {doc.toPersonName}
                    </span>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
          {confirm === 'handover' ? (
            <>
              <p className="br-muted">These tasks{local ? ' would be' : ' will be'} created in Jira, each linked to its work item and labelled blastradius-handover.</p>
              <ul className="br-confirm">
                {writeBack.handover.map((task) => (
                  <li key={task.actionId}>
                    <span className="br-num br-confirm__key">{task.linkedIssueKey ?? 'Task'}</span>
                    <span>
                      <strong>{task.title}</strong>
                      <br />
                      For {task.assigneeName} · estimate {days(task.estimateDays)}d
                    </span>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
          {confirm === 'brief' ? (
            <>
              <p className="br-muted">
                One Confluence page{local ? ' would be' : ' will be'} created: <strong>{BRIEF_TITLE}: {model.scenarioName}</strong>.
              </p>
              <ul className="br-bullets">
                <li>The scenario diff: {plural(model.bar.length, 'metric')} before, shocked and healed.</li>
                <li>The ownership table: {plural(writeBack.reassign.length + writeBack.docHandoffs.length, 'change')}.</li>
                <li>
                  The decision log: {approvedCount} approved, {total - approvedCount} declined.
                </li>
                <li>The three longest cascade paths, with the engine's reasons.</li>
              </ul>
            </>
          ) : null}
        </Dialog>
      ) : null}
    </div>
  );
}
