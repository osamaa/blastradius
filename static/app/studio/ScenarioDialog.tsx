/** Save, list, load, delete and compare scenarios. */

import { useMemo, useState } from 'react';
import { evaluatePlan, metricsBar, proposeRebalance, simulate } from '../../../src/engine';
import type { Metrics, MetricsBarRow } from '../../../src/engine';
import type { SavedScenario } from '../data/types';
import { Dialog } from '../design/components';
import { Icon } from '../design/icons';
import { describeShock, direction, formatDate, headlineRows, metricUnit, plural } from '../model/derive';
import { useStudioModel } from './useStudio';

interface Recomputed {
  scenario: SavedScenario;
  rows: MetricsBarRow[];
  dropped: number;
}

function summaryLine(m: { baseline: Metrics; shocked: Metrics; healed: Metrics | null }): string {
  const healed = m.healed ? ` → ${m.healed.shipConfidence} healed` : '';
  return `Ship Confidence ${m.baseline.shipConfidence} → ${m.shocked.shipConfidence}${healed} · slip ${m.shocked.projectedSlipDays}d${m.healed ? ` → ${m.healed.projectedSlipDays}d` : ''}`;
}

export function ScenarioDialog({ onClose }: { onClose: () => void }) {
  const model = useStudioModel();
  const [name, setName] = useState(model.scenarioName);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedId, setSavedId] = useState<string | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);

  const canSave = !!model.result && name.trim().length > 0 && !busy;

  const save = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const saved = await model.saveScenario(name);
      setSavedId(saved.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The scenario could not be saved.');
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id: string): Promise<void> => {
    setError(null);
    try {
      await model.deleteScenario(id);
      setPicked((prev) => prev.filter((p) => p !== id));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The scenario could not be deleted.');
    } finally {
      setConfirmDelete(null);
    }
  };

  const togglePick = (id: string): void => {
    setPicked((prev) => (prev.includes(id) ? prev.filter((p) => p !== id) : [...prev, id].slice(-2)));
  };

  // Comparison is recomputed on the graph on screen, so both columns describe the same org.
  const compared = useMemo<Recomputed[]>(() => {
    if (!model.graph || picked.length !== 2) return [];
    return picked
      .map((id) => model.scenarios.find((s) => s.id === id))
      .filter((s): s is SavedScenario => !!s)
      .map((scenario) => {
        const result = simulate(model.graph!, scenario.shocks);
        let healed: Metrics | null = null;
        if (scenario.approvedActionIds) {
          const plan = proposeRebalance(model.graph!, result);
          const known = new Set(plan.actions.map((a) => a.id));
          healed = evaluatePlan(model.graph!, result, plan, scenario.approvedActionIds.filter((id) => known.has(id))).healed.metrics;
        }
        return {
          scenario,
          rows: headlineRows(metricsBar(result.baseline.metrics, result.shocked.metrics, healed)),
          dropped: scenario.shocks.length - result.shocks.length,
        };
      });
  }, [model.graph, model.scenarios, picked]);

  return (
    <Dialog title="Scenarios" onClose={onClose} wide testId="scenario-dialog">
      <section className="br-scn__save">
        <label className="br-field">
          <span className="br-label">Save the scenario on screen</span>
          <span className="br-scn__saverow">
            <input
              className="br-input"
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                setSavedId(null);
              }}
              placeholder="Name this scenario"
              disabled={!model.result}
              maxLength={80}
              data-autofocus={model.result ? '' : undefined}
              data-testid="scenario-name"
              onKeyDown={(e) => {
                if (e.key === 'Enter' && canSave) void save();
              }}
            />
            <button type="button" className="br-btn br-btn--primary" disabled={!canSave} onClick={() => void save()} data-testid="scenario-save">
              {busy ? <span className="br-spinner" /> : <Icon name="save" />} Save
            </button>
          </span>
        </label>
        <p className="br-subtlest">
          {model.result
            ? `Saves ${plural(model.shocks.length, 'shock')}${model.plan ? ` and the ${model.selectedActions.length} approved plan actions` : ''}, with the engine's numbers.`
            : 'Break something first: there is no scenario on screen to save.'}
        </p>
        {savedId ? (
          <p className="br-scn__saved" role="status" data-testid="scenario-saved">
            <Icon name="check" /> Saved.
          </p>
        ) : null}
        {error ? (
          <p className="br-scn__error" role="alert">
            <Icon name="warning" /> {error}
          </p>
        ) : null}
        {model.scenariosError ? (
          <p className="br-scn__error" role="alert">
            <Icon name="warning" /> Saved scenarios could not be loaded: {model.scenariosError}
          </p>
        ) : null}
      </section>

      <section className="br-scn__list">
        <div className="br-block__head">
          <h3 className="br-block__title">
            Saved <span className="br-badge br-num">{model.scenarios.length}</span>
          </h3>
          <span className="br-subtlest">{picked.length === 2 ? 'Comparing two scenarios' : 'Tick two to compare'}</span>
        </div>
        {model.scenarios.length === 0 ? (
          <p className="br-block__empty" data-testid="scenario-empty">
            Nothing saved yet. A saved scenario keeps its shocks and the actions you approved, so you can load it again or compare it with another.
          </p>
        ) : (
          <ul className="br-scn__items">
            {model.scenarios.map((scenario) => (
              <li key={scenario.id} className={`br-scn__item${picked.includes(scenario.id) ? ' is-picked' : ''}`} data-testid="scenario-item">
                <input type="checkbox" className="br-check" checked={picked.includes(scenario.id)} onChange={() => togglePick(scenario.id)} aria-label={`Compare ${scenario.name}`} data-testid="scenario-compare" />
                <div className="br-scn__text">
                  <div className="br-scn__name">{scenario.name}</div>
                  <div className="br-muted br-num">{summaryLine(scenario.summary)}</div>
                  <div className="br-subtlest">
                    {scenario.shocks.map((s) => describeShock(model.graph, s)).join(' + ') || 'No shocks'} · saved {formatDate(scenario.createdAt)}
                  </div>
                </div>
                <div className="br-scn__tools">
                  {confirmDelete === scenario.id ? (
                    <>
                      <button type="button" className="br-btn br-btn--danger br-btn--sm" onClick={() => void remove(scenario.id)} data-testid="scenario-delete-yes">
                        Delete
                      </button>
                      <button type="button" className="br-btn br-btn--subtle br-btn--sm" onClick={() => setConfirmDelete(null)}>
                        Keep
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="br-btn br-btn--outline br-btn--sm"
                        onClick={() => {
                          model.loadScenario(scenario);
                          onClose();
                        }}
                        data-testid="scenario-load"
                      >
                        Load
                      </button>
                      <button type="button" className="br-btn br-btn--subtle br-btn--icon br-btn--sm" onClick={() => setConfirmDelete(scenario.id)} aria-label={`Delete ${scenario.name}`} data-testid="scenario-delete">
                        <Icon name="trash" size={14} />
                      </button>
                    </>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {compared.length === 2 ? (
        <section className="br-scn__compare" data-testid="scenario-comparison">
          <h3 className="br-block__title">Side by side</h3>
          <div className="br-msg__table">
            <table className="br-table br-table--compare">
              <thead>
                <tr>
                  <th scope="col">Metric</th>
                  <th scope="col">Before</th>
                  {compared.map((c, i) => (
                    <th key={c.scenario.id} scope="col" colSpan={2}>
                      <span className="br-scn__col">{i === 0 ? 'A' : 'B'}</span> {c.scenario.name}
                    </th>
                  ))}
                </tr>
                <tr className="br-table__sub">
                  <th />
                  <th />
                  {compared.map((c) => [
                    <th key={`${c.scenario.id}-s`} scope="col">
                      Shocked
                    </th>,
                    <th key={`${c.scenario.id}-h`} scope="col">
                      Healed
                    </th>,
                  ])}
                </tr>
              </thead>
              <tbody>
                {compared[0]!.rows.map((row, r) => {
                  const other = compared[1]!.rows[r]!;
                  const better = direction(row, row.shocked, other.shocked);
                  return (
                    <tr key={row.key} data-testid={`compare-${row.key}`}>
                      <th scope="row">{row.label}</th>
                      <td className="br-num">
                        {row.baseline}
                        {metricUnit(row)}
                      </td>
                      {[row, other].map((cell, i) => {
                        const wins = (i === 0 && better === 'better') || (i === 1 && better === 'worse');
                        return [
                          <td key={`${i}-s`} className={`br-num${wins ? ' br-scn__win' : ''}`} data-testid={`compare-${row.key}-${i === 0 ? 'a' : 'b'}-shocked`} data-value={cell.shocked}>
                            {cell.shocked}
                            {metricUnit(cell)}
                            {wins ? <span className="br-scn__winmark"> less damage</span> : null}
                          </td>,
                          <td key={`${i}-h`} className="br-num">
                            {cell.healed === null ? <span className="br-subtlest">no plan</span> : `${cell.healed}${metricUnit(cell)}`}
                          </td>,
                        ];
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="br-footnote">
            Both scenarios are re-run by the engine on the graph on screen, so the columns describe the same org.
            {compared.some((c) => c.dropped > 0) ? ' Some shocks target items that are no longer in this graph and were left out.' : ''}
          </p>
        </section>
      ) : null}
    </Dialog>
  );
}
