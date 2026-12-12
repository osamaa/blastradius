/** The inspect drawer: one node, and the engine's exact causal chain for why it is impacted. */

import { CAPACITY_CUT_PRESETS, SLIP_PRESETS, explainImpact } from '../../../src/engine';
import type { GraphNode } from '../../../src/engine';
import { Icon } from '../design/icons';
import { IMPACT_WORD, plural } from '../model/derive';
import { NodeFacts, NodeHeader } from './NodeFacts';
import { useStudioModel } from './useStudio';

const SEVERITY_WORD = { low: 'Low', medium: 'Medium', high: 'High', critical: 'Critical' } as const;

export function InspectDrawer({ node }: { node: GraphNode }) {
  const model = useStudioModel();
  const result = model.view === 'before' ? null : model.result;
  const impact = result?.impacts.find((i) => i.nodeId === node.id);
  const steps = result ? explainImpact(result, node.id) : [];
  const heal = model.view === 'healed' ? model.healMarks?.get(node.id) : undefined;

  return (
    <div className="br-drawer" data-testid="inspect-drawer" data-node-id={node.id}>
      <div className="br-drawer__head">
        <NodeHeader
          node={node}
          extra={
            <button type="button" className="br-btn br-btn--subtle br-btn--icon" onClick={() => model.select(null)} aria-label="Close the inspector" data-testid="inspect-close">
              <Icon name="close" />
            </button>
          }
        />
      </div>
      <div className="br-drawer__body" tabIndex={0}>
        <section className="br-why">
          <h3 className="br-why__title">Why is this node impacted?</h3>
          {impact && result ? (
            <>
              <div className="br-why__meta">
                <span className={`br-badge br-badge--wave${Math.max(1, Math.min(3, impact.wave))}`}>{impact.wave === 0 ? 'Epicentre' : `Wave ${impact.wave}`}</span>
                <span className="br-badge br-badge--outline">{IMPACT_WORD[impact.kind]}</span>
                <span className="br-badge br-badge--outline">{SEVERITY_WORD[impact.severity]} severity</span>
                {impact.slipDays > 0 ? (
                  <span className="br-badge br-badge--outline br-num" data-testid="inspect-slip" data-value={impact.slipDays}>
                    {plural(impact.slipDays, 'business day')} later
                  </span>
                ) : null}
                {impact.hop > impact.wave ? <span className="br-badge br-badge--outline br-num">{impact.hop} hops away</span> : null}
              </div>
              <ol className="br-chain" data-testid="causal-chain">
                {steps.map((sentence, i) => (
                  <li key={i} className="br-chain__step">
                    <span className="br-chain__n br-num" aria-hidden="true">
                      {i + 1}
                    </span>
                    <span>{sentence}</span>
                  </li>
                ))}
              </ol>
              {heal ? (
                <p className={`br-why__heal${heal.state === 'unchanged' ? ' is-unchanged' : ''}`}>
                  <Icon name={heal.state === 'unchanged' ? 'info' : 'check'} />
                  <span>
                    {heal.state === 'resolved'
                      ? `With the approved plan: ${heal.tag}.`
                      : heal.state === 'improved'
                        ? `With the approved plan it improves: ${heal.tag}.`
                        : 'The approved plan does not change this.'}
                  </span>
                </p>
              ) : null}
            </>
          ) : result ? (
            <p className="br-muted" data-testid="not-impacted">
              It is not. This scenario does not reach it: nothing it depends on finishes later, and it lost no owner or author.
            </p>
          ) : (
            <>
              <p className="br-muted">Nothing is broken yet, so nothing reaches this node. Break it to see what depends on it.</p>
              <div className="br-why__actions">
                {node.kind === 'person' ? (
                  <>
                    <button type="button" className="br-btn br-btn--danger br-btn--sm" onClick={() => model.addShock({ type: 'remove_person', personId: node.id })}>
                      <Icon name="userX" size={14} /> Remove
                    </button>
                    <button type="button" className="br-btn br-btn--outline br-btn--sm" onClick={() => model.addShock({ type: 'remove_person', personId: node.id, outOfOfficeDays: 10 })}>
                      Out for 2 weeks
                    </button>
                  </>
                ) : null}
                {node.kind === 'epic' || node.kind === 'issue'
                  ? (Object.entries(SLIP_PRESETS) as Array<[string, number]>).map(([label, days]) => (
                      <button key={label} type="button" className="br-btn br-btn--outline br-btn--sm br-num" onClick={() => model.addShock({ type: 'slip', nodeId: node.id, businessDays: days })}>
                        Slip {label}
                      </button>
                    ))
                  : null}
                {node.kind === 'team'
                  ? CAPACITY_CUT_PRESETS.map((pct) => (
                      <button key={pct} type="button" className="br-btn br-btn--outline br-btn--sm br-num" onClick={() => model.addShock({ type: 'cut_capacity', teamId: node.id, percent: pct })}>
                        Cut −{pct}%
                      </button>
                    ))
                  : null}
                {node.kind === 'doc' || node.kind === 'goal' ? <span className="br-subtlest">Pages and goals break through the people and work behind them.</span> : null}
              </div>
            </>
          )}
        </section>
        <section className="br-block">
          <h3 className="br-block__title">Details</h3>
          <NodeFacts node={node} />
        </section>
      </div>
    </div>
  );
}
