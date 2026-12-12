/**
 * The local simulation of a chat with the Rebalance agent. Inside Jira the
 * button that opens this calls `rovo.open` instead and this never appears.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { proposeRebalance } from '../../../src/engine';
import { buildRebalanceConversation, type ChatMessage } from '../data/local-rebalance';
import { Dialog } from '../design/components';
import { Icon } from '../design/icons';
import { prefersReducedMotion } from '../design/theme';
import { useStudioModel } from './useStudio';

export function RebalanceChat({ prompt, onClose }: { prompt: string; onClose: () => void }) {
  const model = useStudioModel();
  const { graph, result } = model;
  const plan = useMemo(() => model.plan ?? (graph && result ? proposeRebalance(graph, result) : null), [model.plan, graph, result]);
  const script = useMemo<ChatMessage[]>(() => {
    if (!graph || !result || !plan) return [{ from: 'you', text: prompt }, { from: 'rebalance', text: 'There is no shock to work on yet. Break something in the Studio first, then ask again.' }];
    return buildRebalanceConversation({ graph, result, plan, prompt });
  }, [graph, result, plan, prompt]);

  const [shown, setShown] = useState(1);
  const [answer, setAnswer] = useState<'yes' | 'no' | null>(null);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (shown >= script.length) return;
    if (prefersReducedMotion()) {
      setShown(script.length);
      return;
    }
    const timer = setTimeout(() => setShown((n) => n + 1), 650);
    return () => clearTimeout(timer);
  }, [shown, script.length]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' });
  }, [shown, answer]);

  const typing = shown < script.length;

  return (
    <Dialog title="Ask @Rebalance" eyebrow="Local simulation, not Rovo" onClose={onClose} wide testId="rebalance-chat">
      <p className="br-chat__notice" data-testid="chat-notice">
        <Icon name="info" />
        <span>
          This is a local simulation. No language model is involved: every reply below is assembled from the engine's output for the scenario on screen. Inside Jira, this button opens the real Rebalance agent in Rovo
          chat with the same prompt.
        </span>
      </p>
      <div className="br-chat" role="log" aria-live="polite">
        {script.slice(0, shown).map((message, i) => (
          <div key={i} className={`br-msg br-msg--${message.from}`}>
            <div className="br-msg__who">{message.from === 'you' ? 'You' : 'Rebalance (simulated)'}</div>
            <div className="br-msg__body">
              <p>{message.text}</p>
              {message.bullets ? (
                <ul className="br-bullets">
                  {message.bullets.map((b, j) => (
                    <li key={j}>{b}</li>
                  ))}
                </ul>
              ) : null}
              {message.table ? (
                <div className="br-msg__table">
                  <table className="br-table">
                    <thead>
                      <tr>
                        {message.table.columns.map((c) => (
                          <th key={c} scope="col">
                            {c}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {message.table.rows.map((row, j) => (
                        <tr key={j}>
                          {row.map((cell, k) => (
                            <td key={k}>{cell}</td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : null}
              {message.ask === 'confirm-apply' && answer === null ? (
                <div className="br-msg__ask">
                  <button
                    type="button"
                    className="br-btn br-btn--primary"
                    onClick={() => {
                      setAnswer('yes');
                      if (!model.plan) model.requestPlan();
                    }}
                    data-testid="chat-yes"
                  >
                    Yes, apply it
                  </button>
                  <button type="button" className="br-btn br-btn--outline" onClick={() => setAnswer('no')}>
                    Not now
                  </button>
                </div>
              ) : null}
            </div>
          </div>
        ))}
        {answer ? (
          <>
            <div className="br-msg br-msg--you">
              <div className="br-msg__who">You</div>
              <div className="br-msg__body">
                <p>{answer === 'yes' ? 'Yes, apply it.' : 'Not now.'}</p>
              </div>
            </div>
            <div className="br-msg br-msg--rebalance" data-testid="chat-result">
              <div className="br-msg__who">Rebalance (simulated)</div>
              <div className="br-msg__body">
                <p>
                  {answer === 'yes'
                    ? 'Simulated only: nothing was written to Jira or Confluence, because this is the local preview. The plan is open in the Rescue plan panel, where you can approve a subset and see the healed numbers.'
                    : 'Nothing was changed. The plan stays available in the Rescue plan panel.'}
                </p>
              </div>
            </div>
          </>
        ) : null}
        {typing ? (
          <div className="br-msg br-msg--rebalance">
            <div className="br-msg__who">Rebalance (simulated)</div>
            <div className="br-msg__body br-msg__typing" aria-label="Preparing the next reply">
              <span />
              <span />
              <span />
            </div>
          </div>
        ) : null}
        <div ref={endRef} />
      </div>
    </Dialog>
  );
}
