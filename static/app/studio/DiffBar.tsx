/**
 * The bottom dock: shockwave transport on the left, the Before / Shocked /
 * Healed bar on the right. Every value is a row of the engine's `metricsBar`.
 */

import { useSyncExternalStore } from 'react';
import type { MetricsBarRow } from '../../../src/engine';
import { AnimatedNumber } from '../design/components';
import { Icon } from '../design/icons';
import { direction, headlineRows, metricUnit } from '../model/derive';
import { useStudioModel } from './useStudio';

const WAVE_LABEL = ['Epicentre', 'Wave 1', 'Wave 2', 'Wave 3'];
const SHORT_LABEL: Partial<Record<MetricsBarRow['key'], string>> = {
  shipConfidence: 'Ship Confidence',
  blockedItems: 'Blocked Items',
  orphanedDocs: 'Orphaned Docs',
  projectedSlipDays: 'Projected Slip Days',
  spofCount: 'SPOF Count',
};

function Cell(props: { row: MetricsBarRow; state: 'before' | 'shocked' | 'healed'; value: number | null; against: number | null; active: boolean; onPick?: () => void }) {
  const { row, state, value, against } = props;
  const dir = value !== null && against !== null ? direction(row, value, against) : 'same';
  const label = state === 'before' ? 'Before' : state === 'shocked' ? 'Shocked' : 'Healed';
  return (
    <div className={`br-metric__cell br-metric__cell--${state}${props.active ? ' is-active' : ''}${value === null ? ' is-empty' : ''}`} data-dir={dir}>
      <div className="br-metric__state">{label}</div>
      <div className="br-metric__value">
        {value === null ? (
          <span className="br-metric__dash" data-testid={`metric-${row.key}-${state}`} data-value="">
            –
          </span>
        ) : (
          <>
            <AnimatedNumber value={value} testId={`metric-${row.key}-${state}`} />
            {metricUnit(row) ? <span className="br-metric__unit">{metricUnit(row)}</span> : null}
            {dir !== 'same' ? (
              <span className={`br-metric__trend br-metric__trend--${dir}`} role="img" aria-label={`${value > (against ?? value) ? 'up' : 'down'}, ${dir} than ${state === 'healed' ? 'shocked' : 'before'}`}>
                {value > (against ?? value) ? '▲' : '▼'}
              </span>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}

export function DiffBar() {
  const model = useStudioModel();
  const play = useSyncExternalStore(model.playback.subscribe, model.playback.getSnapshot);
  const rows = headlineRows(model.bar);
  const has = !!model.result;
  const inShock = model.view === 'shocked' && has;

  return (
    <footer className="br-dock" aria-label="Scenario results">
      <div className="br-transport" role="group" aria-label="Shockwave playback">
        <div className="br-transport__buttons">
          <button type="button" className="br-btn br-btn--subtle br-btn--icon" disabled={!has} onClick={() => { model.setView('shocked'); model.playback.replay(); }} aria-label="Replay the shockwave" title="Replay" data-testid="play-replay">
            <Icon name="replay" />
          </button>
          <button type="button" className="br-btn br-btn--subtle br-btn--icon" disabled={!has} onClick={() => { model.setView('shocked'); model.playback.stepBack(); }} aria-label="Previous wave" title="Previous wave" data-testid="play-back">
            <Icon name="stepBack" />
          </button>
          <button
            type="button"
            className="br-btn br-btn--primary br-btn--icon br-transport__play"
            disabled={!has || play.reduced}
            onClick={() => {
              model.setView('shocked');
              if (play.playing) model.playback.pause();
              else model.playback.play();
            }}
            aria-label={play.playing ? 'Pause' : 'Play the shockwave'}
            title={play.reduced ? 'Motion is reduced: use the step buttons' : play.playing ? 'Pause' : 'Play'}
            data-testid="play-toggle"
          >
            <Icon name={play.playing ? 'pause' : 'play'} />
          </button>
          <button type="button" className="br-btn br-btn--subtle br-btn--icon" disabled={!has} onClick={() => { model.setView('shocked'); model.playback.stepForward(); }} aria-label="Next wave" title="Next wave" data-testid="play-forward">
            <Icon name="stepForward" />
          </button>
          <select
            className="br-select br-transport__rate"
            aria-label="Playback speed"
            value={play.rate}
            disabled={!has || play.reduced}
            onChange={(e) => model.playback.setRate(Number(e.target.value))}
          >
            <option value={0.5}>0.5×</option>
            <option value={1}>1×</option>
            <option value={2}>2×</option>
          </select>
        </div>
        <ol className="br-waves" aria-label="Waves" data-testid="wave-stepper" data-wave={has ? play.wave : ''} data-done={has && play.done ? 'true' : 'false'}>
          {[0, 1, 2, 3].map((wave) => {
            const exists = has && wave <= play.waves;
            const reached = exists && (inShock ? wave <= play.wave : true);
            const current = exists && inShock && wave === play.wave && !play.done;
            return (
              <li key={wave} className={`br-waves__step br-waves__step--${wave}${reached ? ' is-reached' : ''}${current ? ' is-current' : ''}${exists ? '' : ' is-absent'}`}>
                <button
                  type="button"
                  className="br-waves__btn"
                  disabled={!exists}
                  onClick={() => {
                    model.setView('shocked');
                    model.playback.seekToWave(wave);
                  }}
                  title={`Show up to ${WAVE_LABEL[wave]!.toLowerCase()}`}
                  aria-current={current ? 'step' : undefined}
                >
                  <span className="br-waves__ring" aria-hidden="true">
                    {wave === 0 ? '!' : wave}
                  </span>
                  <span className="br-sr-only">Show up to </span>
                  <span className="br-waves__label">{WAVE_LABEL[wave]}</span>
                </button>
              </li>
            );
          })}
        </ol>
        <div className="br-transport__status" role="status" aria-live="polite" data-testid="playback-status">
          {!has
            ? 'Break something to start a shockwave.'
            : play.reduced
              ? 'Motion is reduced: every wave is shown at once. Step through them with the buttons.'
              : play.playing
                ? `${WAVE_LABEL[play.wave]} is travelling`
                : play.done
                  ? 'All waves have landed.'
                  : `Paused at ${WAVE_LABEL[play.wave]!.toLowerCase()}.`}
        </div>
      </div>

      <div className="br-metrics" data-testid="diff-bar">
        {rows.map((row) => (
          <section key={row.key} className={`br-metric${row.key === 'shipConfidence' ? ' br-metric--lead' : ''}`} aria-label={row.label}>
            <h3 className="br-metric__label">{SHORT_LABEL[row.key] ?? row.label}</h3>
            <div className="br-metric__cells">
              <Cell row={row} state="before" value={row.baseline} against={null} active={model.view === 'before'} />
              <Cell row={row} state="shocked" value={has ? row.shocked : null} against={row.baseline} active={model.view === 'shocked'} />
              <Cell row={row} state="healed" value={has ? row.healed : null} against={has ? row.shocked : null} active={model.view === 'healed'} />
            </div>
          </section>
        ))}
        {rows.length === 0 ? <div className="br-metrics__empty">No metrics yet.</div> : null}
      </div>
    </footer>
  );
}
