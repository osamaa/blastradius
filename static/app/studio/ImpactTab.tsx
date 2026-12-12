/** The cascade as a list, wave by wave, plus the Monte Carlo view of the same scenario. */

import { useSyncExternalStore } from 'react';
import type { ImpactedNode, NodeId, SlipDistribution } from '../../../src/engine';
import { Icon, KindGlyph } from '../design/icons';
import { impactTag, nodeTitle, percent, plural } from '../model/derive';
import { MONTE_CARLO_RUNS, MONTE_CARLO_SEED } from '../model/useMonteCarlo';
import { useStudioModel } from './useStudio';

const WAVE_NAME = ['Epicentre', 'Wave 1 · direct hits', 'Wave 2 · knock-on', 'Wave 3 · downstream'];

function Dist({ d }: { d: SlipDistribution | undefined }) {
  if (!d) return <td className="br-num br-subtlest">…</td>;
  return (
    <td className="br-num">
      {d.p50} / {d.p80} / {d.p95}
    </td>
  );
}

export function ImpactTab() {
  const model = useStudioModel();
  const play = useSyncExternalStore(model.playback.subscribe, model.playback.getSnapshot);
  const result = model.result;
  if (!result) {
    return (
      <div className="br-tab">
        <div className="br-state">
          <span className="br-state__icon br-subtlest">
            <Icon name="wave" size={28} />
          </span>
          <h3 className="br-state__title">Nothing is broken yet</h3>
          <p className="br-state__body">Pick a demo scenario, use the chaos controls, or drag a person, epic or team into the Blast Zone. The cascade is listed here wave by wave.</p>
        </div>
      </div>
    );
  }

  const reached = model.view === 'healed' ? Number.POSITIVE_INFINITY : play.done ? Number.POSITIVE_INFINITY : play.wave;
  const groups = new Map<number, ImpactedNode[]>();
  for (const impact of result.impacts) {
    if (!groups.has(impact.wave)) groups.set(impact.wave, []);
    groups.get(impact.wave)!.push(impact);
  }
  const hit = result.impacts.filter((i) => i.wave > 0).length;
  const waves = Math.max(0, result.waves.length - 1);
  const mc = model.monteCarlo;
  const healedMc = model.healedMonteCarlo;
  const goalName = (id: NodeId): string => model.nodes.get(id)?.key ?? nodeTitle(model.nodes.get(id));

  return (
    <div className="br-tab" data-testid="impact-tab">
      <section className="br-impact-head">
        <div className="br-eyebrow">Blast radius</div>
        <div className="br-impact-head__title">{model.scenarioName}</div>
        <div className="br-muted">
          <span className="br-num" data-testid="impact-count" data-value={hit}>
            {hit}
          </span>{' '}
          {hit === 1 ? 'node' : 'nodes'} hit in {plural(waves, 'wave')}. Click one to see why.
        </div>
      </section>

      {[...groups.keys()]
        .sort((a, b) => a - b)
        .map((wave) => {
          const items = groups.get(wave)!;
          const shown = wave <= reached;
          return (
            <section key={wave} className={`br-wave br-wave--${Math.min(3, wave)}${shown ? '' : ' is-pending'}`} data-testid={`wave-${wave}`}>
              <h3 className="br-wave__title">
                <span className={`br-wave__mark br-wave__mark--${Math.min(3, wave)}`} aria-hidden="true">
                  {wave === 0 ? '!' : wave}
                </span>
                {WAVE_NAME[Math.min(3, wave)]}
                <span className="br-num br-subtlest">{items.length}</span>
              </h3>
              {shown ? (
                <ul className="br-impacts">
                  {items.map((impact) => {
                    const node = model.nodes.get(impact.nodeId);
                    const heal = model.view === 'healed' ? model.healMarks?.get(impact.nodeId) : undefined;
                    return (
                      <li key={impact.nodeId}>
                        <button
                          type="button"
                          className={`br-impact${model.selectedId === impact.nodeId ? ' is-selected' : ''}`}
                          onClick={() => model.select(impact.nodeId)}
                          data-testid={`impact-${impact.nodeId}`}
                        >
                          {node ? <KindGlyph kind={node.kind} /> : null}
                          <span className="br-impact__name">{nodeTitle(node)}</span>
                          {heal && heal.state !== 'unchanged' ? (
                            <span className="br-badge br-badge--heal">
                              <Icon name="check" size={11} />
                              {heal.tag}
                            </span>
                          ) : (
                            <span className={`br-badge br-badge--wave${Math.max(1, Math.min(3, wave))}`}>{impactTag(impact, result.shocks)}</span>
                          )}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="br-wave__pending">Not reached yet.</p>
              )}
            </section>
          );
        })}

      <section className="br-block br-mc" data-testid="monte-carlo" data-status={mc.status}>
        <h3 className="br-block__title">
          Monte Carlo
          <span className="br-badge br-badge--outline br-num">{MONTE_CARLO_RUNS} runs</span>
        </h3>
        {mc.result ? (
          <>
            <table className="br-table">
              <caption className="br-sr-only">Slip in business days and chance of missing each goal date</caption>
              <thead>
                <tr>
                  <th scope="col">Goal</th>
                  <th scope="col">Slip P50 / P80 / P95</th>
                  <th scope="col">Miss chance</th>
                </tr>
              </thead>
              <tbody>
                {mc.result.goals.map((goal) => {
                  const healedGoal = healedMc.result?.goals.find((g) => g.goalId === goal.goalId)?.shocked;
                  return (
                    <tr key={goal.goalId} data-testid={`mc-${goal.goalId}`}>
                      <th scope="row" title={nodeTitle(model.nodes.get(goal.goalId))}>
                        {goalName(goal.goalId)}
                      </th>
                      <td className="br-num">
                        <span data-testid="mc-shocked">
                          {goal.shocked.p50} / {goal.shocked.p80} / {goal.shocked.p95}
                        </span>
                        {healedGoal ? (
                          <span className="br-mc__healed">
                            healed {healedGoal.p50} / {healedGoal.p80} / {healedGoal.p95}
                          </span>
                        ) : null}
                      </td>
                      <td className="br-num">
                        <span className="br-subtlest">{percent(goal.baseline.missProbability)} →</span> <strong>{percent(goal.shocked.missProbability)}</strong>
                        {healedGoal ? <span className="br-mc__healed">healed {percent(healedGoal.missProbability)}</span> : null}
                      </td>
                    </tr>
                  );
                })}
                {mc.result.goals.length === 0 ? (
                  <tr>
                    <th scope="row">Worst deliverable</th>
                    <Dist d={mc.result.overall.shocked} />
                    <td className="br-num">
                      <span className="br-subtlest">{percent(mc.result.overall.baseline.missProbability)} →</span> <strong>{percent(mc.result.overall.shocked.missProbability)}</strong>
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
            <p className="br-footnote">
              Slip in business days past each goal date. Effort, pick-up delay and ramp-up are sampled per work item, seed {MONTE_CARLO_SEED}
              {mc.ranOn ? `, computed on the ${mc.ranOn}` : ''}. Estimates overrun more often than they underrun, so the median is usually worse than the single projection.
            </p>
          </>
        ) : mc.status === 'failed' ? (
          <p className="br-block__empty">Monte Carlo could not be computed for this graph.</p>
        ) : (
          <div className="br-mc__loading" role="status">
            <span className="br-spinner" /> Sampling {MONTE_CARLO_RUNS} futures
          </div>
        )}
      </section>
    </div>
  );
}
