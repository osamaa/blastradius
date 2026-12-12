/**
 * Jira issue panel: "Local Blast Radius" for one issue. What breaks if this
 * issue slips or its assignee leaves, a mini shockwave, the headline numbers
 * and a way into the Studio. Built for a narrow column.
 */

import { useMemo, useState } from 'react';
import { SLIP_PRESETS, buildIndex, simulate } from '../../../src/engine';
import type { Shock } from '../../../src/engine';
import { ErrorState, LoadingState, ProvenanceBanner, SourceBadges } from '../design/components';
import { BrandMark, Icon, KindGlyph } from '../design/icons';
import { MiniWave } from '../graph/MiniWave';
import { describeShock, impactTag, nodeTitle, plural, scoreTone } from '../model/derive';
import { useBoot } from '../model/useBoot';

type Choice = { id: string; label: string; aria: string; shock: Shock };

export function IssuePanel() {
  const boot = useBoot('issue-panel');
  const graph = boot.envelope?.graph ?? null;
  const issueKey = boot.context?.issueKey ?? null;
  const [choiceId, setChoiceId] = useState('slip-10');
  const [studioNote, setStudioNote] = useState(false);

  const issue = useMemo(() => {
    if (!graph || !issueKey) return undefined;
    return graph.nodes.find((n) => (n.kind === 'issue' || n.kind === 'epic') && n.key === issueKey);
  }, [graph, issueKey]);

  const choices = useMemo<Choice[]>(() => {
    if (!graph || !issue) return [];
    const out: Choice[] = (Object.entries(SLIP_PRESETS) as Array<[string, number]>).map(([label, days]) => ({
      id: `slip-${days}`,
      label: `Slips ${label}`,
      aria: `This issue slips by ${days / 5} week${days === 5 ? '' : 's'}`,
      shock: { type: 'slip', nodeId: issue.id, businessDays: days },
    }));
    const assignee = buildIndex(graph).assignee.get(issue.id)?.other;
    const person = assignee ? graph.nodes.find((n) => n.id === assignee) : undefined;
    if (person) {
      out.push({ id: 'leave', label: `${nodeTitle(person)} leaves`, aria: `The assignee, ${nodeTitle(person)}, leaves`, shock: { type: 'remove_person', personId: person.id } });
    }
    return out;
  }, [graph, issue]);

  const choice = choices.find((c) => c.id === choiceId) ?? choices[0];
  const result = useMemo(() => (graph && choice ? simulate(graph, [choice.shock]) : null), [graph, choice]);

  const openStudio = async (): Promise<void> => {
    if (!boot.data) return;
    const ok = await boot.data.openStudio(boot.scope, issue?.id ?? null);
    if (!ok) setStudioNote(true);
  };

  const header = (
    <header className="br-panel__head">
      <BrandMark size={22} />
      <h1 className="br-panel__title">Local Blast Radius</h1>
      {graph ? <SourceBadges graph={graph} compact /> : null}
    </header>
  );

  if (boot.status === 'loading') {
    return (
      <div className="br-panel" data-testid="issue-panel" data-status="loading">
        {header}
        <LoadingState label="Reading the graph around this issue" />
      </div>
    );
  }

  if (boot.status === 'error') {
    return (
      <div className="br-panel" data-testid="issue-panel" data-status="error">
        {header}
        <ErrorState
          title="The graph could not be loaded"
          detail={boot.error ?? 'Unknown error.'}
          actions={
            <>
              <button type="button" className="br-btn br-btn--primary" onClick={boot.reload}>
                Try again
              </button>
              <button type="button" className="br-btn br-btn--outline" onClick={boot.switchToFallback}>
                Show the demo org
              </button>
            </>
          }
        />
      </div>
    );
  }

  if (!graph || !issue || !choice || !result) {
    const empty = !graph || graph.nodes.length === 0;
    return (
      <div className="br-panel" data-testid="issue-panel" data-status="empty">
        {header}
        <div className="br-state br-panel__empty" data-testid="panel-empty">
          <h2 className="br-state__title">{empty ? 'No graph yet' : 'This issue is not in the graph'}</h2>
          <p className="br-state__body">
            {empty
              ? 'BlastRadius has no people, work items or pages to read in this project yet. Open the Studio to seed the demo org or to reload.'
              : `${issueKey ?? 'This issue'} was not among the work items BlastRadius read for this project. Open the Studio to reload the graph.`}
          </p>
          <div className="br-state__actions">
            <button type="button" className="br-btn br-btn--primary" onClick={() => void openStudio()}>
              Open BlastRadius Studio <Icon name="arrowRight" />
            </button>
          </div>
          {studioNote ? <p className="br-subtlest">Open the BlastRadius tab of this Jira project.</p> : null}
        </div>
      </div>
    );
  }

  const before = result.baseline.metrics;
  const after = result.shocked.metrics;
  const hits = result.impacts.filter((i) => i.wave > 0);
  const goalsHit = hits.filter((i) => i.nodeKind === 'goal').length;
  const top = [...hits].sort((a, b) => b.slipDays - a.slipDays || a.wave - b.wave || (a.nodeId < b.nodeId ? -1 : 1)).slice(0, 4);
  const nodes = new Map(graph.nodes.map((n) => [n.id, n]));
  const contained = hits.length === 0;
  const sentence = describeShock(graph, choice.shock);

  return (
    <div className="br-panel" data-testid="issue-panel" data-status="ready" data-reference-date={graph.referenceDate}>
      {header}
      {boot.envelope ? <ProvenanceBanner provenance={boot.envelope.provenance} mode={boot.data?.mode ?? 'local'} compact /> : null}

      <div className="br-panel__issue">
        <KindGlyph kind={issue.kind} size={16} />
        <span className="br-num br-panel__key" data-testid="panel-issue-key">
          {issue.key}
        </span>
        <span className="br-truncate">{nodeTitle(issue)}</span>
      </div>

      <div className="br-panel__what">
        <span className="br-label" id="br-whatif">
          What if it
        </span>
        <div className="br-seg br-panel__seg" role="group" aria-labelledby="br-whatif">
          {choices.map((c) => (
            <button key={c.id} type="button" className="br-seg__btn" aria-pressed={c.id === choice.id} title={c.aria} onClick={() => setChoiceId(c.id)} data-testid={`panel-choice-${c.id}`}>
              {c.id === 'leave' ? (
                <>
                  <Icon name="userX" size={13} /> {c.label}
                </>
              ) : (
                c.label
              )}
            </button>
          ))}
        </div>
      </div>

      <p className="br-panel__verdict" data-testid="panel-verdict">
        {contained ? (
          <>
            <strong>Contained.</strong> If {sentence}, nothing else in the graph moves.
          </>
        ) : (
          <>
            If {sentence}, <strong>{plural(hits.length, 'other node')}</strong> {hits.length === 1 ? 'is' : 'are'} hit
            {goalsHit > 0 ? (
              <>
                , including <strong>{plural(goalsHit, 'goal')}</strong>
              </>
            ) : null}
            .
          </>
        )}
      </p>

      <dl className="br-tiles">
        <div className="br-tile">
          <dt>Ship Confidence</dt>
          <dd className="br-num">
            <span className="br-tile__from">{before.shipConfidence}</span>
            <Icon name="arrowRight" size={14} />
            <span className={`br-tone-${scoreTone(after.shipConfidence)}`} data-testid="panel-confidence" data-value={after.shipConfidence}>
              {after.shipConfidence}
            </span>
          </dd>
        </div>
        <div className="br-tile">
          <dt>Nodes hit</dt>
          <dd className="br-num" data-testid="panel-hit" data-value={hits.length}>
            {hits.length}
          </dd>
        </div>
        <div className="br-tile">
          <dt>Blocked items</dt>
          <dd className="br-num" data-testid="panel-blocked" data-value={after.blockedItems}>
            {after.blockedItems}
          </dd>
        </div>
        <div className="br-tile">
          <dt>Projected slip</dt>
          <dd className="br-num" data-testid="panel-slip" data-value={after.projectedSlipDays}>
            {after.projectedSlipDays}
            <span className="br-tile__unit">d</span>
          </dd>
        </div>
      </dl>

      <MiniWave graph={graph} result={result} height={250} />

      {top.length > 0 ? (
        <section className="br-panel__list">
          <h2 className="br-eyebrow">Hit hardest</h2>
          <ul>
            {top.map((impact) => {
              const node = nodes.get(impact.nodeId);
              return (
                <li key={impact.nodeId} className="br-panel__row">
                  <span className={`br-wave__mark br-wave__mark--${Math.min(3, impact.wave)}`} title={`Wave ${impact.wave}`}>
                    {impact.wave}
                  </span>
                  {node ? <KindGlyph kind={node.kind} /> : null}
                  <span className="br-panel__rowname">{nodeTitle(node)}</span>
                  <span className={`br-badge br-badge--wave${Math.max(1, Math.min(3, impact.wave))}`}>{impactTag(impact, result.shocks)}</span>
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}

      <footer className="br-panel__foot">
        <button type="button" className="br-btn br-btn--primary" onClick={() => void openStudio()} data-testid="panel-open-studio">
          Open in BlastRadius Studio <Icon name="arrowRight" />
        </button>
        <span className="br-subtlest">{studioNote ? 'Open the BlastRadius tab of this Jira project.' : 'See the full cascade and a rescue plan.'}</span>
      </footer>
    </div>
  );
}
