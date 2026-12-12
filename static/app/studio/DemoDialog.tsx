/** Seed and reset the demo org, each behind a confirmation that says exactly what it touches. */

import { useState } from 'react';
import { DEMO_LABEL } from '../../../src/data/demo-org';
import { Dialog } from '../design/components';
import { Icon } from '../design/icons';
import { useStudioModel } from './useStudio';

export function DemoDialog({ action, onClose }: { action: 'seed' | 'reset'; onClose: () => void }) {
  const model = useStudioModel();
  const [state, setState] = useState<{ status: 'idle' | 'working' | 'done' | 'error'; message: string | null }>({ status: 'idle', message: null });
  const local = model.data?.mode === 'local';
  const seed = action === 'seed';

  const run = async (): Promise<void> => {
    if (!model.data || !model.context) return;
    setState({ status: 'working', message: null });
    try {
      const outcome = seed ? await model.data.seedDemoOrg(model.scope, model.context.today) : await model.data.resetDemoData(model.scope);
      model.setDemoSeeded(seed);
      setState({ status: 'done', message: outcome.message });
      await model.reload({ refresh: true });
    } catch (e) {
      setState({ status: 'error', message: e instanceof Error ? e.message : 'That did not work.' });
    }
  };

  return (
    <Dialog
      title={seed ? 'Seed the demo org?' : 'Reset the demo data?'}
      eyebrow={local ? 'Local preview: nothing is created on any site' : 'Demo data'}
      onClose={onClose}
      testId={`demo-${action}-dialog`}
      footer={
        state.status === 'done' ? (
          <button type="button" className="br-btn br-btn--primary" onClick={onClose} data-autofocus data-testid="demo-done">
            Done
          </button>
        ) : (
          <>
            <button type="button" className="br-btn br-btn--subtle" onClick={onClose}>
              Cancel
            </button>
            <button
              type="button"
              className={`br-btn ${seed ? 'br-btn--primary' : 'br-btn--danger'}`}
              onClick={() => void run()}
              disabled={state.status === 'working'}
              data-autofocus
              data-testid="demo-confirm"
            >
              {state.status === 'working' ? <span className="br-spinner" /> : null}
              {seed ? 'Seed Demo Org' : 'Reset Demo Data'}
            </button>
          </>
        )
      }
    >
      {seed ? (
        <>
          <p>
            This creates a small invented company, <strong>Quillpond</strong>, launching an invented product: 6 epics, 15 issues with their blocking links, and 7 Confluence pages across Marketing, Operations, Legal and
            Product.
          </p>
          <p className="br-demo__plain" data-testid="demo-plain">
            It creates only new items, and every one is tagged <code>{DEMO_LABEL}</code>. Nothing that already exists is changed.
          </p>
          {local ? <p className="br-muted">In this local preview the demo org is only loaded in your browser.</p> : <p className="br-muted">New items can take a few minutes to appear in the Teamwork Graph; the Studio reads Jira and Confluence directly, so it shows them at once.</p>}
        </>
      ) : (
        <>
          <p>This removes the Quillpond demo org.</p>
          <p className="br-demo__plain" data-testid="demo-plain">
            It removes only items tagged <code>{DEMO_LABEL}</code>, the ones "Seed Demo Org" created. Nothing else is touched.
          </p>
          {local ? <p className="br-muted">In this local preview it only clears the demo org from your browser.</p> : null}
        </>
      )}
      {state.status === 'done' ? (
        <p className="br-scn__saved" role="status" data-testid="demo-result">
          <Icon name="check" /> {state.message}
        </p>
      ) : null}
      {state.status === 'error' ? (
        <p className="br-scn__error" role="alert">
          <Icon name="warning" /> {state.message}
        </p>
      ) : null}
    </Dialog>
  );
}
