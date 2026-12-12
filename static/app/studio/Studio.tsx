/** BlastRadius Studio: the full-viewport project page. */

import { useEffect, useRef, useState } from 'react';
import { rebalancePrompt } from '../data/local-rebalance';
import { ErrorState, ProvenanceBanner, SourceBadges } from '../design/components';
import { BrandMark, Icon } from '../design/icons';
import { currentMode, onThemeChange, setLocalTheme } from '../design/theme';
import { describeShock, originLabel, plural } from '../model/derive';
import { ChaosPanel } from './ChaosPanel';
import { DemoDialog } from './DemoDialog';
import { DiffBar } from './DiffBar';
import { GraphCanvas } from './GraphCanvas';
import { RebalanceChat } from './RebalanceChat';
import { ScenarioDialog } from './ScenarioDialog';
import { SidePanel } from './SidePanel';
import { StudioContext, useStudio, type StudioModel } from './useStudio';

function TopBar(props: { model: StudioModel; onScenarios: () => void; onDemo: (action: 'seed' | 'reset') => void; onTogglePanel: () => void; panelOpen: boolean }) {
  const { model } = props;
  const [menu, setMenu] = useState(false);
  const [mode, setMode] = useState(currentMode);
  const menuRef = useRef<HTMLDivElement>(null);
  const graph = model.graph;
  const local = model.data?.mode === 'local';

  useEffect(() => {
    setMode(currentMode());
    return onThemeChange(() => setMode(currentMode()));
  }, []);

  useEffect(() => {
    if (!menu) return;
    const close = (event: MouseEvent | KeyboardEvent): void => {
      if (event instanceof KeyboardEvent) {
        if (event.key === 'Escape') setMenu(false);
        return;
      }
      if (!menuRef.current?.contains(event.target as Node)) setMenu(false);
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', close);
    };
  }, [menu]);

  return (
    <header className="br-top">
      <div className="br-top__brand">
        <BrandMark size={28} />
        <div className="br-top__names">
          <h1 className="br-top__title">BlastRadius</h1>
          <div className="br-top__sub br-truncate" data-testid="graph-name">
            {graph && graph.nodes.length > 0 ? (graph.name ?? (model.context?.projectKey ? `Project ${model.context.projectKey}` : 'This project')) : 'Org earthquake simulator'}
          </div>
        </div>
      </div>
      {graph && model.envelope && graph.nodes.length > 0 ? (
        <div className="br-top__prov" data-testid="provenance" data-reference-date={graph.referenceDate}>
          <span className="br-badge br-badge--outline" data-testid="origin-badge">
            {originLabel(model.envelope.provenance.origin)}
          </span>
          <SourceBadges graph={graph} />
          <span className="br-top__counts br-num">
            {plural(graph.nodes.length, 'node')} · {plural(graph.edges.length, 'edge')}
          </span>
        </div>
      ) : null}
      <div className="br-top__actions">
        {model.status === 'ready' ? (
          <>
            <button type="button" className="br-btn br-btn--outline" onClick={props.onScenarios} data-testid="open-scenarios">
              <Icon name="layers" /> Scenarios
              {model.scenarios.length > 0 ? <span className="br-badge br-num">{model.scenarios.length}</span> : null}
            </button>
            <div className="br-menu" ref={menuRef}>
              <button type="button" className="br-btn br-btn--outline" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu((v) => !v)} data-testid="open-demo-menu">
                <Icon name="database" /> Demo data <Icon name="chevronDown" size={12} />
              </button>
              {menu ? (
                <div className="br-menu__list" role="menu">
                  <button
                    type="button"
                    role="menuitem"
                    className="br-menu__item"
                    onClick={() => {
                      setMenu(false);
                      props.onDemo('seed');
                    }}
                    data-testid="menu-seed"
                  >
                    <span className="br-menu__label">Seed Demo Org</span>
                    <span className="br-menu__hint">Create the Quillpond launch org, tagged blastradius-demo</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="br-menu__item"
                    onClick={() => {
                      setMenu(false);
                      props.onDemo('reset');
                    }}
                    data-testid="menu-reset"
                  >
                    <span className="br-menu__label">Reset Demo Data</span>
                    <span className="br-menu__hint">Remove only what Seed Demo Org created</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="br-menu__item"
                    onClick={() => {
                      setMenu(false);
                      void model.reload({ refresh: true });
                    }}
                  >
                    <span className="br-menu__label">Reload the graph</span>
                    <span className="br-menu__hint">Read the data again</span>
                  </button>
                </div>
              ) : null}
            </div>
            <button type="button" className="br-btn br-btn--outline br-btn--icon br-top__panel" onClick={props.onTogglePanel} aria-pressed={props.panelOpen} aria-label="Show or hide the details panel" title="Details panel">
              <Icon name="panel" />
            </button>
          </>
        ) : null}
        {local ? (
          <button
            type="button"
            className="br-btn br-btn--subtle br-btn--icon"
            onClick={() => {
              const next = currentMode() === 'dark' ? 'light' : 'dark';
              setLocalTheme(next);
              setMode(next);
            }}
            aria-label={mode === 'dark' ? 'Switch to the light theme' : 'Switch to the dark theme'}
            title="Theme (local preview only; in Jira the app follows your Atlassian theme)"
            data-testid="theme-toggle"
          >
            <Icon name={mode === 'dark' ? 'sun' : 'moon'} />
          </button>
        ) : null}
      </div>
    </header>
  );
}

function EmptyGraph({ model, onSeed }: { model: StudioModel; onSeed: () => void }) {
  return (
    <div className="br-empty" data-testid="empty-state">
      <svg className="br-empty__art" viewBox="0 0 320 180" aria-hidden="true">
        <g fill="none" stroke="currentColor" strokeLinecap="round">
          <circle cx="160" cy="90" r="26" strokeWidth="2" strokeDasharray="3 7" opacity="0.7" />
          <circle cx="160" cy="90" r="54" strokeWidth="1.6" strokeDasharray="2 9" opacity="0.45" />
          <circle cx="160" cy="90" r="84" strokeWidth="1.2" strokeDasharray="1 11" opacity="0.28" />
          <path d="M70 60 118 78M250 52 198 76M84 136l40-26M236 138l-40-28" strokeWidth="1.4" strokeDasharray="4 6" opacity="0.4" />
        </g>
        <circle cx="160" cy="90" r="7" fill="var(--br-wave-1)" />
        <circle cx="66" cy="58" r="9" fill="none" stroke="currentColor" strokeWidth="1.6" strokeDasharray="3 4" opacity="0.55" />
        <rect x="243" y="42" width="18" height="18" rx="4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeDasharray="3 4" opacity="0.55" />
        <path d="M78 128 88 138 78 148 68 138Z" fill="none" stroke="currentColor" strokeWidth="1.6" strokeDasharray="3 4" opacity="0.55" />
        <path d="M232 128h12l5 5v15h-17Z" fill="none" stroke="currentColor" strokeWidth="1.6" strokeDasharray="3 4" opacity="0.55" />
      </svg>
      <h2 className="br-empty__title">Nothing to shake yet</h2>
      <p className="br-empty__body">
        BlastRadius found no people, work items or pages it can read here{model.context?.projectKey ? ` in project ${model.context.projectKey}` : ''}. Seed the demo org to see the whole product on an invented company in
        under a minute, or add some work and reload.
      </p>
      <div className="br-state__actions">
        <button type="button" className="br-btn br-btn--primary" onClick={onSeed} data-testid="empty-seed">
          <Icon name="database" /> Seed Demo Org
        </button>
        <button type="button" className="br-btn br-btn--outline" onClick={() => void model.reload({ refresh: true })}>
          <Icon name="reset" /> Reload
        </button>
      </div>
      <p className="br-empty__fine">Seeding creates only items tagged blastradius-demo. "Reset Demo Data" removes exactly those again.</p>
    </div>
  );
}

function Skeleton() {
  return (
    <div className="br-studio__main" aria-busy="true" data-testid="loading-state">
      <div className="br-rail">
        <div className="br-skeleton" style={{ height: 14, width: '40%' }} />
        {[0, 1, 2].map((i) => (
          <div key={i} className="br-skeleton" style={{ height: 58 }} />
        ))}
        <div className="br-skeleton" style={{ height: 14, width: '50%', marginTop: 12 }} />
        <div className="br-skeleton" style={{ height: 120 }} />
      </div>
      <div className="br-canvas br-canvas--loading" role="status">
        <span className="br-spinner" />
        <span className="br-muted">Reading the graph</span>
      </div>
      <div className="br-side is-open">
        <div style={{ padding: 16, display: 'grid', gap: 12 }}>
          <div className="br-skeleton" style={{ height: 84 }} />
          <div className="br-skeleton" style={{ height: 56 }} />
          <div className="br-skeleton" style={{ height: 56 }} />
          <div className="br-skeleton" style={{ height: 56 }} />
        </div>
      </div>
    </div>
  );
}

export function Studio() {
  const model = useStudio();
  const [scenarios, setScenarios] = useState(false);
  const [demo, setDemo] = useState<'seed' | 'reset' | null>(null);
  const [chat, setChat] = useState<string | null>(null);
  const [rovoNote, setRovoNote] = useState<string | null>(null);
  const [panelOpen, setPanelOpen] = useState(false);
  const [smallNote, setSmallNote] = useState(true);
  const focused = useRef(false);

  const graph = model.graph;
  const ready = model.status === 'ready' && !!graph;
  const empty = ready && graph.nodes.length === 0;
  const sparse = ready && !empty && (graph.nodes.length < 12 || !graph.nodes.some((n) => n.kind === 'goal'));

  // A link from the issue panel can name the node to open.
  useEffect(() => {
    if (!ready || focused.current) return;
    focused.current = true;
    try {
      const focus = new URLSearchParams(window.location.search).get('focus');
      if (focus && model.nodes.has(focus)) model.select(focus);
    } catch {
      // No query string to read.
    }
  }, [ready, model]);

  // On narrow screens the details panel opens itself when there is something new to read.
  useEffect(() => {
    if (model.selectedId || model.result) setPanelOpen(true);
  }, [model.selectedId, model.result]);

  const askRebalance = async (): Promise<void> => {
    if (!model.data) return;
    const prompt = rebalancePrompt(
      model.shocks.map((s) => describeShock(graph, s)),
      model.context?.projectKey ?? null,
    );
    setRovoNote(null);
    const outcome = await model.data.askRebalance({ prompt });
    if (outcome.kind === 'local-simulation') setChat(prompt);
    else if (outcome.kind === 'unavailable') setRovoNote(`Rovo chat could not be opened: ${outcome.reason} The rescue plan in this panel is computed without it.`);
  };

  return (
    <StudioContext.Provider value={model}>
      <div className="br-studio" data-status={model.status} data-mode={model.data?.mode ?? ''}>
        <TopBar model={model} onScenarios={() => setScenarios(true)} onDemo={setDemo} onTogglePanel={() => setPanelOpen((v) => !v)} panelOpen={panelOpen} />

        {ready && model.envelope && !empty ? <ProvenanceBanner provenance={model.envelope.provenance} mode={model.data?.mode ?? 'local'} /> : null}
        {rovoNote ? (
          <div className="br-banner br-banner--warning" role="alert">
            <Icon name="warning" />
            <span>{rovoNote}</span>
            <span className="br-banner__actions">
              <button type="button" className="br-btn br-btn--subtle br-btn--sm" onClick={() => setRovoNote(null)}>
                Dismiss
              </button>
            </span>
          </div>
        ) : null}

        {model.status === 'loading' ? <Skeleton /> : null}

        {model.status === 'error' ? (
          <div className="br-studio__center">
            <ErrorState
              title="The graph could not be loaded"
              detail={`${model.error ?? 'Unknown error.'} Nothing was changed. You can try again, or explore the built-in demo org instead; it is invented data and will be labelled as a fallback.`}
              actions={
                <>
                  <button type="button" className="br-btn br-btn--primary" onClick={() => void model.reload({ refresh: true })} data-testid="error-retry">
                    <Icon name="reset" /> Try again
                  </button>
                  <button type="button" className="br-btn br-btn--outline" onClick={model.switchToFallback} data-testid="error-fallback">
                    Explore the demo org
                  </button>
                </>
              }
            />
          </div>
        ) : null}

        {empty ? (
          <div className="br-studio__center">
            <EmptyGraph model={model} onSeed={() => setDemo('seed')} />
          </div>
        ) : null}

        {ready && !empty ? (
          <>
            <div className="br-studio__main">
              <ChaosPanel />
              <div className="br-studio__stage">
                <GraphCanvas />
                {sparse && smallNote ? (
                  <div className="br-sparse" role="note" data-testid="sparse-note">
                    <Icon name="info" />
                    <span>
                      This graph is small ({plural(graph.nodes.length, 'node')}
                      {graph.nodes.some((n) => n.kind === 'goal') ? '' : ', no goals'}). Everything works on it; for the full walkthrough, seed the demo org.
                    </span>
                    <button type="button" className="br-btn br-btn--primary br-btn--sm" onClick={() => setDemo('seed')}>
                      Seed Demo Org
                    </button>
                    <button type="button" className="br-btn br-btn--subtle br-btn--icon br-btn--sm" onClick={() => setSmallNote(false)} aria-label="Dismiss">
                      <Icon name="close" size={14} />
                    </button>
                  </div>
                ) : null}
              </div>
              <SidePanel open={panelOpen} onAskRebalance={() => void askRebalance()} />
            </div>
            <DiffBar />
          </>
        ) : null}

        {scenarios ? <ScenarioDialog onClose={() => setScenarios(false)} /> : null}
        {demo ? <DemoDialog action={demo} onClose={() => setDemo(null)} /> : null}
        {chat ? <RebalanceChat prompt={chat} onClose={() => setChat(null)} /> : null}
      </div>
    </StudioContext.Provider>
  );
}
