/**
 * Confluence macro: the "BlastRadius Impact Snapshot". A page an executive can
 * read without touching anything: the verdict, Ship Confidence, the top
 * fragilities and the diff of the last saved scenario. Everything is computed
 * by the engine on the graph that was just loaded.
 */

import { useMemo, useState } from 'react';
import { analyzeFragility, evaluatePlan, metricsBar, proposeRebalance, simulate } from '../../../src/engine';
import type { Metrics } from '../../../src/engine';
import { ErrorState, LoadingState, Meter, ProvenanceBanner, ScoreRing, SourceBadges } from '../design/components';
import { BrandMark, Icon, KindGlyph } from '../design/icons';
import { VERDICT_BANDS, describeShock, direction, formatDate, headlineRows, metricUnit, nodeTitle, plural, scoreTone, verdictOf } from '../model/derive';
import { useBoot } from '../model/useBoot';

export function Macro() {
  const boot = useBoot('macro', { scenarios: true });
  const graph = boot.envelope?.graph ?? null;
  const [studioNote, setStudioNote] = useState(false);

  const report = useMemo(() => (graph && graph.nodes.length > 0 ? analyzeFragility(graph) : null), [graph]);
  const last = boot.scenarios[0] ?? null;
  const scenario = useMemo(() => {
    if (!graph || !last || graph.nodes.length === 0) return null;
    const result = simulate(graph, last.shocks);
    if (result.shocks.length === 0) return { rows: null, dropped: last.shocks.length, shocks: [] as string[] };
    let healed: Metrics | null = null;
    if (last.approvedActionIds) {
      const plan = proposeRebalance(graph, result);
      const known = new Set(plan.actions.map((a) => a.id));
      healed = evaluatePlan(graph, result, plan, last.approvedActionIds.filter((id) => known.has(id))).healed.metrics;
    }
    return {
      rows: headlineRows(metricsBar(result.baseline.metrics, result.shocked.metrics, healed)),
      dropped: last.shocks.length - result.shocks.length,
      shocks: result.shocks.map((s) => describeShock(graph, s)),
    };
  }, [graph, last]);

  const openStudio = async (): Promise<void> => {
    if (!boot.data) return;
    const ok = await boot.data.openStudio(boot.scope, null);
    if (!ok) setStudioNote(true);
  };

  const header = (
    <header className="br-snap__head">
      <BrandMark size={26} />
      <div className="br-snap__names">
        <h1 className="br-snap__title">BlastRadius Impact Snapshot</h1>
        <div className="br-snap__sub br-truncate">{graph && graph.nodes.length > 0 ? (graph.name ?? (boot.context?.projectKey ? `Project ${boot.context.projectKey}` : 'This project')) : 'Org fragility at a glance'}</div>
      </div>
      {graph && graph.nodes.length > 0 ? (
        <div className="br-snap__meta">
          <SourceBadges graph={graph} compact />
          <span className="br-subtlest br-num" data-testid="macro-date">
            as of {formatDate(graph.referenceDate)}
          </span>
        </div>
      ) : null}
    </header>
  );

  if (boot.status === 'loading') {
    return (
      <article className="br-snap" data-testid="macro" data-status="loading">
        {header}
        <LoadingState label="Reading the graph" />
      </article>
    );
  }

  if (boot.status === 'error') {
    return (
      <article className="br-snap" data-testid="macro" data-status="error">
        {header}
        <ErrorState
          title="The snapshot could not be loaded"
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
      </article>
    );
  }

  if (!graph || !report) {
    return (
      <article className="br-snap" data-testid="macro" data-status="empty">
        {header}
        <div className="br-state br-snap__empty" data-testid="macro-empty">
          <h2 className="br-state__title">Nothing to report yet</h2>
          <p className="br-state__body">BlastRadius found no people, work items or pages to read. Open the Studio in your Jira project to seed the demo org, then reload this page.</p>
          <div className="br-state__actions">
            <button type="button" className="br-btn br-btn--primary" onClick={() => void openStudio()}>
              Open BlastRadius Studio <Icon name="arrowRight" />
            </button>
          </div>
          {studioNote ? <p className="br-subtlest">Open the BlastRadius tab of your Jira project.</p> : null}
        </div>
      </article>
    );
  }

  const nodes = new Map(graph.nodes.map((n) => [n.id, n]));
  const m = report.metrics;
  const verdict = verdictOf(m.shipConfidence);
  const spofs = [...report.spofs].sort((a, b) => b.criticality - a.criticality).slice(0, 3);
  const late = report.goals.filter((g) => g.slipDays > 0).length;

  return (
    <article className="br-snap" data-testid="macro" data-status="ready" data-reference-date={graph.referenceDate}>
      {header}
      {boot.envelope ? <ProvenanceBanner provenance={boot.envelope.provenance} mode={boot.data?.mode ?? 'local'} compact /> : null}

      <div className="br-snap__grid">
        <section className="br-snap__hero" aria-label="Risk verdict">
          <ScoreRing score={m.shipConfidence} size={112} />
          <div className="br-snap__herotext">
            <div className="br-eyebrow">Risk verdict</div>
            <div className={`br-snap__verdict br-tone-${verdict.tone}`} data-testid="macro-verdict">
              {verdict.label}
            </div>
            <p className="br-snap__line">
              Ship Confidence is{' '}
              <strong className="br-num" data-testid="macro-confidence" data-value={m.shipConfidence}>
                {m.shipConfidence}
              </strong>{' '}
              out of 100{report.goals.length > 0 ? ` across ${plural(report.goals.length, 'goal')}` : ''}.
            </p>
            <ul className="br-snap__chips">
              <li className={`br-badge ${late > 0 ? 'br-badge--danger' : 'br-badge--success'}`}>{late > 0 ? `${plural(late, 'goal')} projected late` : 'No goal projected late'}</li>
              <li className={`br-badge ${m.spofCount > 0 ? 'br-badge--danger' : 'br-badge--success'}`} data-testid="macro-spof" data-value={m.spofCount}>
                {plural(m.spofCount, 'epic or page', 'epics and pages')} with bus factor 1
              </li>
              <li className={`br-badge ${m.divergentDocs > 0 ? 'br-badge--warning' : 'br-badge--success'}`}>
                {plural(m.divergentDocs, 'page')} changed without review
              </li>
            </ul>
          </div>
        </section>

        {report.goals.length > 0 ? (
          <section className="br-snap__card" aria-label="Goals">
            <h2 className="br-snap__h">Goals</h2>
            <ul className="br-snap__goals">
              {report.goals.map((goal) => {
                const tone = scoreTone(goal.confidence.score);
                return (
                  <li key={goal.goalId} data-testid={`macro-goal-${goal.goalId}`}>
                    <div className="br-snap__goaltop">
                      <KindGlyph kind="goal" />
                      <span className="br-snap__goalname">{nodeTitle(nodes.get(goal.goalId))}</span>
                      <span className={`br-snap__goalscore br-num br-tone-${tone}`} data-value={goal.confidence.score}>
                        {goal.confidence.score}
                      </span>
                    </div>
                    <Meter value={goal.confidence.score} tone={tone} />
                    <div className="br-snap__goalmeta">
                      <span>Target {formatDate(goal.targetDate)}</span>
                      <span className={goal.slipDays > 0 ? 'br-tone-bad' : undefined}>
                        {goal.slipDays > 0 ? `projected ${plural(goal.slipDays, 'business day')} late` : `projected ${formatDate(goal.projectedFinishDate)}`}
                      </span>
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        ) : null}

        <section className="br-snap__card" aria-label="Top fragilities">
          <h2 className="br-snap__h">Top fragilities</h2>
          {spofs.length === 0 && report.divergences.length === 0 ? (
            <p className="br-subtlest">Nobody is the only holder of an open epic or a page, and no page changed without an owner review.</p>
          ) : (
            <ul className="br-snap__frag" data-testid="macro-fragilities">
              {spofs.map((spof) => (
                <li key={spof.personId}>
                  <span className="br-snap__fragmark br-snap__fragmark--spof" aria-hidden="true" />
                  <div>
                    <div className="br-snap__fragtitle">
                      {nodeTitle(nodes.get(spof.personId))} <span className="br-badge br-badge--danger">Bus factor 1</span>
                    </div>
                    <div className="br-snap__fragbody">{spof.holds.map((h) => h.reason).join(' ')}</div>
                  </div>
                </li>
              ))}
              {report.divergences.slice(0, 2).map((d) => (
                <li key={`${d.docId}:${d.workId}`}>
                  <span className="br-snap__fragmark br-tone-warn" aria-hidden="true">
                    <Icon name="warning" />
                  </span>
                  <div>
                    <div className="br-snap__fragtitle">
                      {nodeTitle(nodes.get(d.docId))} <span className="br-badge br-badge--warning">Silent divergence</span>
                    </div>
                    <div className="br-snap__fragbody">{d.reason}</div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="br-snap__card" aria-label="Last saved scenario" data-testid="macro-scenario">
          <h2 className="br-snap__h">Last saved scenario</h2>
          {!last ? (
            <p className="br-subtlest" data-testid="macro-no-scenario">
              None saved yet. Save a scenario in the Studio and its before, shocked and healed numbers appear here.
            </p>
          ) : !scenario || !scenario.rows ? (
            <p className="br-subtlest">"{last.name}" targets items that are no longer in this graph, so it cannot be re-run here.</p>
          ) : (
            <>
              <div className="br-snap__scn">
                <span className="br-snap__scnname" data-testid="macro-scenario-name">
                  {last.name}
                </span>
                <span className="br-subtlest">
                  {scenario.shocks.join(' + ')} · saved {formatDate(last.createdAt)}
                </span>
              </div>
              <table className="br-table br-snap__table">
                <thead>
                  <tr>
                    <th scope="col">Metric</th>
                    <th scope="col">Before</th>
                    <th scope="col">Shocked</th>
                    <th scope="col">Healed</th>
                  </tr>
                </thead>
                <tbody>
                  {scenario.rows.map((row) => {
                    const worse = direction(row, row.shocked, row.baseline) === 'worse';
                    const better = row.healed !== null && direction(row, row.healed, row.shocked) === 'better';
                    return (
                      <tr key={row.key} data-testid={`macro-row-${row.key}`}>
                        <th scope="row">{row.label}</th>
                        <td className="br-num">
                          {row.baseline}
                          {metricUnit(row)}
                        </td>
                        <td className={`br-num${worse ? ' br-snap__worse' : ''}`} data-testid="macro-shocked" data-value={row.shocked}>
                          {row.shocked}
                          {metricUnit(row)}
                          {worse ? <span className="br-sr-only"> (worse)</span> : null}
                        </td>
                        <td className={`br-num${better ? ' br-snap__better' : ''}`} data-testid="macro-healed" data-value={row.healed ?? ''}>
                          {row.healed === null ? <span className="br-subtlest">no plan</span> : `${row.healed}${metricUnit(row)}`}
                          {better ? <span className="br-sr-only"> (recovered)</span> : null}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              <p className="br-footnote">
                Re-run by the engine on the current graph{last.approvedActionIds ? `; healed applies the ${plural(last.approvedActionIds.length, 'action')} approved when it was saved` : ''}.
                {scenario.dropped > 0 ? ' Some of its shocks target items that are no longer in this graph and were left out.' : ''}
              </p>
            </>
          )}
        </section>
      </div>

      <footer className="br-snap__foot">
        <button type="button" className="br-btn br-btn--outline br-btn--sm" onClick={() => void openStudio()} data-testid="macro-open-studio">
          Open BlastRadius Studio <Icon name="arrowRight" size={14} />
        </button>
        <span className="br-subtlest">
          {studioNote ? 'Open the BlastRadius tab of your Jira project. ' : ''}
          Verdict bands: {VERDICT_BANDS.onTrack} and above on track, {VERDICT_BANDS.atRisk} to {VERDICT_BANDS.onTrack - 1} at risk, below {VERDICT_BANDS.atRisk} critical.
        </span>
      </footer>
    </article>
  );
}
