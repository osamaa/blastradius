/**
 * Chaos controls: the three demo presets, a builder for each kind of shock, and
 * the list of shocks in play. Every control here is a plain form control, so
 * the whole simulator works from the keyboard; dragging a node into the Blast
 * Zone is a second way to do the same thing.
 */

import { useEffect, useMemo, useState } from 'react';
import { CAPACITY_CUT_PRESETS, SLIP_PRESETS } from '../../../src/engine';
import type { GraphNode, NodeId } from '../../../src/engine';
import { Icon, KindGlyph } from '../design/icons';
import { describeShock, nodeTitle, shockTargetId } from '../model/derive';
import { useStudioModel } from './useStudio';

const OUT_OF_OFFICE = [
  { label: '1 week', short: '1w', days: 5 },
  { label: '2 weeks', short: '2w', days: 10 },
  { label: '4 weeks', short: '4w', days: 20 },
];

function byTitle(a: GraphNode, b: GraphNode): number {
  return nodeTitle(a).localeCompare(nodeTitle(b));
}

function usePick(options: GraphNode[], preferred: NodeId | null): [NodeId, (id: NodeId) => void] {
  const [picked, setPicked] = useState<NodeId>('');
  useEffect(() => {
    if (preferred && options.some((o) => o.id === preferred)) setPicked(preferred);
  }, [preferred, options]);
  const valid = options.some((o) => o.id === picked) ? picked : (options[0]?.id ?? '');
  return [valid, setPicked];
}

export function ChaosPanel() {
  const model = useStudioModel();
  const all = model.graph?.nodes ?? [];
  const people = useMemo(() => all.filter((n) => n.kind === 'person' && n.active !== false).sort(byTitle), [all]);
  const work = useMemo(
    () =>
      all
        .filter((n) => (n.kind === 'epic' || n.kind === 'issue') && n.status !== 'done')
        .sort((a, b) => (a.kind === b.kind ? byTitle(a, b) : a.kind === 'epic' ? -1 : 1)),
    [all],
  );
  const teams = useMemo(() => all.filter((n) => n.kind === 'team').sort(byTitle), [all]);

  const [person, setPerson] = usePick(people, model.selectedId);
  const [item, setItem] = usePick(work, model.selectedId);
  const [team, setTeam] = usePick(teams, model.selectedId);

  return (
    <aside className="br-rail" aria-label="Chaos controls">
      {model.presets.length > 0 ? (
        <section className="br-rail__section">
          <h2 className="br-eyebrow">Demo scenarios</h2>
          <div className="br-presets">
            {model.presets.map((preset, i) => {
              const active = model.shocks.length > 0 && model.scenarioName === preset.name;
              return (
                <button
                  key={preset.id}
                  type="button"
                  className={`br-preset${active ? ' is-active' : ''}`}
                  onClick={() => model.applyPreset(preset)}
                  aria-pressed={active}
                  data-testid={`preset-${preset.id}`}
                >
                  <span className="br-preset__index br-num">{i + 1}</span>
                  <span className="br-preset__text">
                    <span className="br-preset__name">{preset.name}</span>
                    <span className="br-preset__desc">{preset.description}</span>
                  </span>
                </button>
              );
            })}
          </div>
        </section>
      ) : null}

      <section className="br-rail__section">
        <h2 className="br-eyebrow">Break something</h2>

        <div className="br-shockform">
          <label className="br-shockform__label" htmlFor="br-pick-person">
            <KindGlyph kind="person" /> A person is gone
          </label>
          <select id="br-pick-person" className="br-select" value={person} onChange={(e) => setPerson(e.target.value)} disabled={people.length === 0}>
            {people.length === 0 ? <option value="">No people in this graph</option> : null}
            {people.map((p) => (
              <option key={p.id} value={p.id}>
                {nodeTitle(p)}
                {(p as { role?: string | null }).role ? ` (${(p as { role?: string | null }).role})` : ''}
              </option>
            ))}
          </select>
          <div className="br-shockform__row">
            <button
              type="button"
              className="br-btn br-btn--danger br-shockform__grow"
              disabled={!person}
              onClick={() => model.addShock({ type: 'remove_person', personId: person })}
              data-testid="shock-remove"
            >
              <Icon name="userX" /> Remove
            </button>
          </div>
          <div className="br-shockform__row br-shockform__ooo" role="group" aria-label="Mark out of office for">
            <span>Out of office</span>
            {OUT_OF_OFFICE.map((o) => (
              <button
                key={o.days}
                type="button"
                className="br-btn br-btn--outline br-btn--sm br-num"
                disabled={!person}
                onClick={() => model.addShock({ type: 'remove_person', personId: person, outOfOfficeDays: o.days })}
                title={`Out of office for ${o.label}`}
                data-testid={`shock-ooo-${o.days}`}
              >
                <span className="br-sr-only">Out of office </span>
                {o.short}
              </button>
            ))}
          </div>
        </div>

        <div className="br-shockform">
          <label className="br-shockform__label" htmlFor="br-pick-item">
            <KindGlyph kind="epic" /> An epic or issue slips
          </label>
          <select id="br-pick-item" className="br-select" value={item} onChange={(e) => setItem(e.target.value)} disabled={work.length === 0}>
            {work.length === 0 ? <option value="">No open work in this graph</option> : null}
            {work.map((w) => (
              <option key={w.id} value={w.id}>
                {w.key ? `${w.key} · ` : ''}
                {nodeTitle(w)}
              </option>
            ))}
          </select>
          <div className="br-shockform__row" role="group" aria-label="Slip by">
            {(Object.entries(SLIP_PRESETS) as Array<[string, number]>).map(([label, days]) => (
              <button
                key={label}
                type="button"
                className="br-btn br-btn--outline br-shockform__grow br-num"
                disabled={!item}
                onClick={() => model.addShock({ type: 'slip', nodeId: item, businessDays: days })}
                title={`Slip by ${days / 5} week${days === 5 ? '' : 's'}`}
                data-testid={`shock-slip-${days}`}
              >
                <span className="br-sr-only">Slip </span>
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="br-shockform">
          <label className="br-shockform__label" htmlFor="br-pick-team">
            <KindGlyph kind="team" /> A team loses capacity
          </label>
          <select id="br-pick-team" className="br-select" value={team} onChange={(e) => setTeam(e.target.value)} disabled={teams.length === 0}>
            {teams.length === 0 ? <option value="">No teams in this graph</option> : null}
            {teams.map((t) => (
              <option key={t.id} value={t.id}>
                {nodeTitle(t)}
              </option>
            ))}
          </select>
          <div className="br-shockform__row" role="group" aria-label="Cut capacity by">
            {CAPACITY_CUT_PRESETS.map((pct) => (
              <button
                key={pct}
                type="button"
                className="br-btn br-btn--outline br-shockform__grow br-num"
                disabled={!team}
                onClick={() => model.addShock({ type: 'cut_capacity', teamId: team, percent: pct })}
                title={`Cut capacity by ${pct} percent`}
                data-testid={`shock-cut-${pct}`}
              >
                <span className="br-sr-only">Cut capacity </span>−{pct}%
              </button>
            ))}
          </div>
        </div>
      </section>

      <section className="br-rail__section br-rail__section--grow" aria-live="polite">
        <div className="br-rail__head">
          <h2 className="br-eyebrow">Shocks in play</h2>
          {model.shocks.length > 0 ? (
            <button type="button" className="br-btn br-btn--subtle br-btn--sm" onClick={model.clearShocks} data-testid="shock-clear">
              Clear all
            </button>
          ) : null}
        </div>
        {model.shocks.length === 0 ? (
          <p className="br-rail__empty">None yet. Pick a scenario, use the controls above, or drag a node into the Blast Zone. Shocks compound.</p>
        ) : (
          <ul className="br-shocklist">
            {model.shocks.map((shock, i) => {
              const target = model.nodes.get(shockTargetId(shock));
              return (
                <li key={`${shock.type}:${shockTargetId(shock)}`} className="br-shock">
                  <span className="br-shock__glyph">{target ? <KindGlyph kind={target.kind} /> : null}</span>
                  <button type="button" className="br-shock__text" onClick={() => model.select(shockTargetId(shock))} title="Show on the graph">
                    {describeShock(model.graph, shock)}
                  </button>
                  <button
                    type="button"
                    className="br-btn br-btn--subtle br-btn--icon br-btn--sm"
                    onClick={() => model.removeShock(i)}
                    aria-label={`Undo: ${describeShock(model.graph, shock)}`}
                  >
                    <Icon name="close" size={14} />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {model.result && model.result.warnings.length > 0 ? (
          <details className="br-warnings">
            <summary>{model.result.warnings.length} data note{model.result.warnings.length === 1 ? '' : 's'} from the engine</summary>
            <ul className="br-bullets">
              {model.result.warnings.slice(0, 8).map((w, i) => (
                <li key={i}>{w}</li>
              ))}
            </ul>
          </details>
        ) : null}
      </section>
    </aside>
  );
}
