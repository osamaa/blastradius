/** Fragility overview: Ship Confidence overall and per goal, single points of failure, silent divergence. */

import { Meter, ScoreRing } from '../design/components';
import { Icon, KindGlyph } from '../design/icons';
import { formatDate, nodeTitle, plural, scoreTone, verdictOf } from '../model/derive';
import { useStudioModel } from './useStudio';

export function OverviewTab() {
  const model = useStudioModel();
  const shown = model.shownSnapshot;
  const baseline = model.baselineSnapshot;
  if (!shown || !baseline) return null;
  const score = shown.metrics.shipConfidence;
  const verdict = verdictOf(score);
  const changed = model.view !== 'before';
  const stateWord = model.view === 'healed' ? 'after the approved plan' : model.view === 'shocked' ? 'after the shock' : 'today';

  return (
    <div className="br-tab" data-testid="overview-tab">
      <section className="br-hero">
        <ScoreRing score={score} size={84} />
        <div className="br-hero__text">
          <div className="br-eyebrow">Ship Confidence, {stateWord}</div>
          <div className={`br-hero__verdict br-tone-${verdict.tone}`} data-testid="overall-verdict">
            {verdict.label}
          </div>
          <div className="br-muted">
            <span className="br-num" data-testid="overall-confidence">
              {score}
            </span>{' '}
            out of 100{changed ? <span className="br-num"> (was {baseline.metrics.shipConfidence})</span> : null}
            {shown.goals.length > 0 ? `, across ${plural(shown.goals.length, 'goal')} weighted by priority` : ', scored on the whole graph because it has no goals'}
          </div>
        </div>
      </section>

      {shown.goals.length > 0 ? (
        <section className="br-block">
          <h3 className="br-block__title">Goals</h3>
          <ul className="br-goals">
            {shown.goals.map((goal) => {
              const node = model.nodes.get(goal.goalId);
              const before = baseline.goals.find((g) => g.goalId === goal.goalId);
              const tone = scoreTone(goal.confidence.score);
              return (
                <li key={goal.goalId}>
                  <button type="button" className="br-goal" onClick={() => model.select(goal.goalId)} data-testid={`goal-${goal.goalId}`}>
                    <span className="br-goal__top">
                      <KindGlyph kind="goal" />
                      <span className="br-goal__name">{nodeTitle(node)}</span>
                      <span className={`br-goal__score br-num br-tone-${tone}`} data-testid="goal-score" data-value={goal.confidence.score}>
                        {goal.confidence.score}
                      </span>
                    </span>
                    <Meter value={goal.confidence.score} tone={tone} ghost={changed && before ? before.confidence.score : null} />
                    <span className="br-goal__meta">
                      <span>{node?.key ?? 'Goal'}</span>
                      <span>Target {formatDate(goal.targetDate)}</span>
                      <span className={goal.slipDays > 0 ? 'br-tone-bad' : undefined}>
                        {goal.slipDays > 0 ? `Projected ${goal.slipDays}d late` : `Projected ${formatDate(goal.projectedFinishDate)}`}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}

      <section className="br-block">
        <h3 className="br-block__title">
          Single points of failure
          <span className="br-badge br-badge--danger br-num" data-testid="spof-people">
            {shown.spofs.length}
          </span>
        </h3>
        {shown.spofs.length === 0 ? (
          <p className="br-block__empty">Nobody is the only holder of an open epic or a page.</p>
        ) : (
          <ul className="br-spofs">
            {shown.spofs.map((spof) => {
              const person = model.nodes.get(spof.personId);
              return (
                <li key={spof.personId}>
                  <button type="button" className="br-spof" onClick={() => model.select(spof.personId)}>
                    <span className="br-spof__head">
                      <span className="br-spof__halo" aria-hidden="true" />
                      <span className="br-spof__name">{nodeTitle(person)}</span>
                      <span className="br-badge br-badge--danger">Bus factor 1</span>
                    </span>
                    <span className="br-spof__role">{(person as { role?: string | null } | undefined)?.role ?? 'Person'} · uniquely holds:</span>
                    <ul className="br-bullets">
                      {spof.holds.map((hold) => (
                        <li key={hold.nodeId}>{hold.reason}</li>
                      ))}
                    </ul>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="br-block">
        <h3 className="br-block__title">
          Silent divergence
          <span className="br-badge br-badge--warning br-num">{shown.divergences.length}</span>
        </h3>
        {shown.divergences.length === 0 ? (
          <p className="br-block__empty">No page changed after its epic started without an owner review.</p>
        ) : (
          <ul className="br-spofs">
            {shown.divergences.map((d) => (
              <li key={`${d.docId}:${d.workId}`}>
                <button type="button" className="br-spof br-spof--warning" onClick={() => model.select(d.docId)}>
                  <span className="br-spof__head">
                    <span className="br-tone-warn">
                      <Icon name="warning" />
                    </span>
                    <span className="br-spof__name">{nodeTitle(model.nodes.get(d.docId))}</span>
                  </span>
                  <span className="br-spof__reason">{d.reason}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {model.fragility && model.fragility.warnings.length > 0 ? (
        <details className="br-warnings">
          <summary>
            {plural(model.fragility.warnings.length, 'data note')} from the engine
          </summary>
          <ul className="br-bullets">
            {model.fragility.warnings.slice(0, 10).map((w, i) => (
              <li key={i}>{w}</li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}
