/**
 * The Studio's state. One hook owns loading, the list of shocks, the view and
 * the approved plan actions; everything the engine produces is derived from
 * those with `useMemo`, so the screen can never show a number that does not
 * match the current graph and shocks.
 */

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { DEMO_PRESETS, type DemoPreset } from '../../../src/data/demo-org';
import { analyzeFragility, buildIndex, evaluatePlan, metricsBar, proposeRebalance, simulate } from '../../../src/engine';
import type {
  FragilityReport,
  GraphIndex,
  GraphNode,
  MetricsBarRow,
  NodeId,
  NodeKind,
  OrgGraph,
  RescuePlan,
  Shock,
  SimulationResult,
  StateSnapshot,
} from '../../../src/engine';
import { createData, createFallbackData } from '../data';
import type { AppContext, BlastRadiusData, GraphEnvelope, GraphScope, SavedScenario } from '../data/types';
import type { HealMark, ImpactMark, NodeMark } from '../graph/GraphView';
import { computeLayout, type Layout } from '../graph/layout';
import { Playback } from '../graph/playback';
import { onReducedMotionChange, prefersReducedMotion } from '../design/theme';
import {
  buildHealMarks,
  buildImpactMarks,
  buildMarks,
  effectiveSelection,
  ghostsOf,
  healEdgesOf,
  mergeShock,
  nodeMap,
  sameShocks,
  scenarioName,
} from '../model/derive';
import { useMonteCarlo, type MonteCarloState } from '../model/useMonteCarlo';

export type ViewMode = 'before' | 'shocked' | 'healed';
export type PanelTab = 'overview' | 'impact' | 'plan';

export interface StudioModel {
  status: 'loading' | 'ready' | 'error';
  error: string | null;
  data: BlastRadiusData | null;
  context: AppContext | null;
  envelope: GraphEnvelope | null;
  graph: OrgGraph | null;
  scope: GraphScope;
  nodes: Map<NodeId, GraphNode>;
  /** The engine's lookup structures for the loaded graph (assignees, owners, teams, children). */
  index: GraphIndex | null;
  layout: Layout;
  fragility: FragilityReport | null;
  /** The demo presets whose targets exist in this graph. */
  presets: DemoPreset[];

  shocks: Shock[];
  result: SimulationResult | null;
  scenarioName: string;
  playback: Playback;
  reducedMotion: boolean;

  planStatus: 'idle' | 'computing' | 'ready';
  plan: RescuePlan | null;
  /** Ids of the plan actions the user has ticked, prerequisites respected. */
  selectedActions: string[];
  declined: ReadonlySet<string>;
  healed: StateSnapshot | null;
  healedGraph: OrgGraph | null;
  /** The state before any shock, and the state the current view shows. */
  baselineSnapshot: StateSnapshot | null;
  shownSnapshot: StateSnapshot | null;
  bar: MetricsBarRow[];

  view: ViewMode;
  tab: PanelTab;
  selectedId: NodeId | null;
  hiddenKinds: ReadonlySet<NodeKind>;
  overlay: boolean;
  query: string;
  matches: ReadonlySet<NodeId> | null;

  marks: ReadonlyMap<NodeId, NodeMark>;
  impactMarks: ReadonlyMap<NodeId, ImpactMark> | null;
  healMarks: ReadonlyMap<NodeId, HealMark> | null;
  healEdges: Array<{ fromId: NodeId; toId: NodeId }>;
  ghosts: ReadonlySet<NodeId>;

  monteCarlo: MonteCarloState;
  healedMonteCarlo: MonteCarloState;

  scenarios: SavedScenario[];
  scenariosError: string | null;

  reload(options?: { refresh?: boolean }): Promise<void>;
  switchToFallback(): void;
  addShock(shock: Shock): void;
  removeShock(index: number): void;
  clearShocks(): void;
  applyPreset(preset: DemoPreset): void;
  loadScenario(scenario: SavedScenario): void;
  requestPlan(): void;
  toggleAction(id: string): void;
  setAllActions(approved: boolean): void;
  setView(view: ViewMode): void;
  setTab(tab: PanelTab): void;
  select(id: NodeId | null): void;
  toggleKinds(kinds: NodeKind[]): void;
  setOverlay(on: boolean): void;
  setQuery(query: string): void;
  saveScenario(name: string): Promise<SavedScenario>;
  deleteScenario(id: string): Promise<void>;
  setDemoSeeded(seeded: boolean): void;
}

const EMPTY_LAYOUT = computeLayout(null);
const EMPTY_SET: ReadonlySet<never> = new Set();
const EMPTY_MAP: ReadonlyMap<NodeId, NodeMark> = new Map<NodeId, NodeMark>();

function messageOf(error: unknown): string {
  return error instanceof Error && error.message ? error.message : 'Something went wrong.';
}

export function useStudio(): StudioModel {
  const [status, setStatus] = useState<StudioModel['status']>('loading');
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<BlastRadiusData | null>(null);
  const [context, setContext] = useState<AppContext | null>(null);
  const [envelope, setEnvelope] = useState<GraphEnvelope | null>(null);
  const [scenarios, setScenarios] = useState<SavedScenario[]>([]);
  const [scenariosError, setScenariosError] = useState<string | null>(null);

  const [shocks, setShocks] = useState<Shock[]>([]);
  const [view, setViewState] = useState<ViewMode>('before');
  const [tab, setTab] = useState<PanelTab>('overview');
  const [selectedId, setSelectedId] = useState<NodeId | null>(null);
  const [hiddenKinds, setHiddenKinds] = useState<ReadonlySet<NodeKind>>(EMPTY_SET);
  const [overlay, setOverlay] = useState(true);
  const [query, setQuery] = useState('');
  const [planRequested, setPlanRequested] = useState(false);
  const [declined, setDeclined] = useState<ReadonlySet<string>>(EMPTY_SET);
  const [reducedMotion, setReducedMotion] = useState(prefersReducedMotion);
  const [loadedName, setLoadedName] = useState<string | null>(null);

  const playbackRef = useRef<Playback | null>(null);
  if (!playbackRef.current) playbackRef.current = new Playback();
  const playback = playbackRef.current;

  const scope = useMemo<GraphScope>(
    () => ({ projectKey: context?.projectKey ?? null, issueKey: null, contentId: null }),
    [context?.projectKey],
  );

  // ----- Loading -----------------------------------------------------------

  const load = useCallback(async (source: BlastRadiusData, refresh: boolean): Promise<void> => {
    setStatus('loading');
    setError(null);
    try {
      const ctx = await source.getContext('studio');
      const loaded = await source.loadGraph({ projectKey: ctx.projectKey }, { refresh });
      setContext(ctx);
      setEnvelope(loaded);
      setStatus('ready');
      try {
        setScenarios(await source.listScenarios({ projectKey: ctx.projectKey }));
        setScenariosError(null);
      } catch (e) {
        setScenariosError(messageOf(e));
      }
    } catch (e) {
      setError(messageOf(e));
      setStatus('error');
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const source = await createData();
      await source.initTheme();
      if (cancelled) return;
      setData(source);
      await load(source, false);
    })();
    return () => {
      cancelled = true;
    };
  }, [load]);

  useEffect(() => {
    playback.setReducedMotion(reducedMotion);
    return onReducedMotionChange(setReducedMotion);
  }, [playback, reducedMotion]);

  const resetScenario = useCallback((): void => {
    setShocks([]);
    setViewState('before');
    setTab('overview');
    setPlanRequested(false);
    setDeclined(EMPTY_SET);
    setSelectedId(null);
    setLoadedName(null);
  }, []);

  const reload = useCallback(
    async (options?: { refresh?: boolean }): Promise<void> => {
      if (!data) return;
      resetScenario();
      await load(data, options?.refresh === true);
    },
    [data, load, resetScenario],
  );

  const switchToFallback = useCallback((): void => {
    const fallback = createFallbackData(error);
    setData(fallback);
    resetScenario();
    void load(fallback, false);
  }, [error, load, resetScenario]);

  // ----- Engine ------------------------------------------------------------

  const graph = envelope?.graph ?? null;
  const nodes = useMemo(() => nodeMap(graph), [graph]);
  const index = useMemo(() => (graph ? buildIndex(graph) : null), [graph]);
  const layout = useMemo(() => (graph ? computeLayout(graph) : EMPTY_LAYOUT), [graph]);
  const fragility = useMemo(() => (graph ? analyzeFragility(graph) : null), [graph]);
  const result = useMemo(() => (graph && shocks.length > 0 ? simulate(graph, shocks) : null), [graph, shocks]);

  const presets = useMemo(
    () =>
      envelope?.presets
        ? envelope.presets
        : DEMO_PRESETS.filter((preset) =>
            preset.shocks.every((s) => nodes.has(s.type === 'remove_person' ? s.personId : s.type === 'slip' ? s.nodeId : s.teamId)),
          ),
    [envelope, nodes],
  );

  // A new simulation restarts the shockwave.
  const lastResult = useRef<SimulationResult | null>(null);
  useEffect(() => {
    if (result === lastResult.current) return;
    lastResult.current = result;
    if (result) playback.load(Math.max(0, result.waves.length - 1), true);
    else playback.load(0, false);
  }, [result, playback]);

  // The rescue plan is computed after a paint, so "Computing" can be shown on large graphs.
  const [planState, setPlanState] = useState<{ for: SimulationResult | null; plan: RescuePlan | null }>({ for: null, plan: null });
  useEffect(() => {
    if (!planRequested || !graph || !result) {
      setPlanState({ for: null, plan: null });
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      if (cancelled) return;
      const plan = proposeRebalance(graph, result);
      if (!cancelled) setPlanState({ for: result, plan });
    }, 0);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [planRequested, graph, result]);
  const plan = planState.for === result ? planState.plan : null;
  const planStatus: StudioModel['planStatus'] = !planRequested || !result ? 'idle' : plan ? 'ready' : 'computing';

  const selectedActions = useMemo(() => {
    if (!plan) return [];
    const approved = new Set(plan.actions.map((a) => a.id).filter((id) => !declined.has(id)));
    return effectiveSelection(plan, approved);
  }, [plan, declined]);

  const evaluation = useMemo(
    () => (graph && result && plan ? evaluatePlan(graph, result, plan, selectedActions) : null),
    [graph, result, plan, selectedActions],
  );
  const healed = evaluation?.healed ?? null;
  const healedGraph = evaluation?.graph ?? null;

  const bar = useMemo<MetricsBarRow[]>(() => {
    if (result) return evaluation ? evaluation.bar : metricsBar(result.baseline.metrics, result.shocked.metrics, null);
    if (fragility) return metricsBar(fragility.metrics, fragility.metrics, null);
    return [];
  }, [result, evaluation, fragility]);

  // The view falls back when what it shows no longer exists.
  const effectiveView: ViewMode = !result ? 'before' : view === 'healed' && !healed ? 'shocked' : view;

  const baselineSnapshot: StateSnapshot | null = result ? result.baseline : fragility;
  const shownSnapshot: StateSnapshot | null =
    effectiveView === 'healed' && healed ? healed : effectiveView === 'shocked' && result ? result.shocked : baselineSnapshot;

  const marks = useMemo<ReadonlyMap<NodeId, NodeMark>>(() => {
    if (!graph || !baselineSnapshot || !shownSnapshot) return EMPTY_MAP;
    return buildMarks(graph, shownSnapshot, baselineSnapshot);
  }, [graph, baselineSnapshot, shownSnapshot]);

  const impactMarks = useMemo(() => (result ? buildImpactMarks(result) : null), [result]);
  const healMarks = useMemo(() => (result && healed ? buildHealMarks(result, healed) : null), [result, healed]);
  const healEdges = useMemo(() => (plan ? healEdgesOf(plan, selectedActions) : []), [plan, selectedActions]);
  const ghosts = useMemo(() => ghostsOf(shocks), [shocks]);

  const matches = useMemo<ReadonlySet<NodeId> | null>(() => {
    const q = query.trim().toLowerCase();
    if (!q || !graph) return null;
    const out = new Set<NodeId>();
    for (const node of graph.nodes) {
      const haystack = `${node.label ?? ''} ${node.key ?? ''} ${(node as { role?: string | null }).role ?? ''}`.toLowerCase();
      if (haystack.includes(q)) out.add(node.id);
    }
    return out;
  }, [query, graph]);

  const monteCarlo = useMonteCarlo(graph, shocks, null, !!result);
  const healedMonteCarlo = useMonteCarlo(healedGraph, shocks, result?.commitments ?? null, !!result && !!healedGraph);

  // ----- Actions -----------------------------------------------------------

  const startScenario = useCallback((next: Shock[], name: string | null): void => {
    setShocks(next);
    setPlanRequested(false);
    setDeclined(EMPTY_SET);
    setLoadedName(name);
    setViewState(next.length > 0 ? 'shocked' : 'before');
    setTab(next.length > 0 ? 'impact' : 'overview');
    setSelectedId(null);
  }, []);

  const addShock = useCallback(
    (shock: Shock): void => {
      startScenario(mergeShock(shocks, shock), null);
    },
    [shocks, startScenario],
  );

  const removeShock = useCallback(
    (index: number): void => {
      startScenario(
        shocks.filter((_, i) => i !== index),
        null,
      );
    },
    [shocks, startScenario],
  );

  const clearShocks = useCallback((): void => startScenario([], null), [startScenario]);

  const applyPreset = useCallback(
    (preset: DemoPreset): void => {
      if (sameShocks(preset.shocks, shocks)) {
        // Same scenario again: replay the shockwave rather than doing nothing.
        setViewState('shocked');
        playback.replay();
        return;
      }
      startScenario([...preset.shocks], preset.name);
    },
    [shocks, startScenario, playback],
  );

  const pendingApproval = useRef<string[] | null>(null);
  const loadScenario = useCallback(
    (scenario: SavedScenario): void => {
      startScenario([...scenario.shocks], scenario.name);
      if (scenario.approvedActionIds) setPlanRequested(true);
      pendingApproval.current = scenario.approvedActionIds;
    },
    [startScenario],
  );

  // A loaded scenario restores which actions were approved once its plan exists.
  useEffect(() => {
    if (!plan || !pendingApproval.current) return;
    const approved = new Set(pendingApproval.current);
    pendingApproval.current = null;
    setDeclined(new Set(plan.actions.map((a) => a.id).filter((id) => !approved.has(id))));
    setViewState('healed');
    setTab('plan');
  }, [plan]);

  const requestPlan = useCallback((): void => {
    setPlanRequested(true);
    setTab('plan');
    setViewState('healed');
    playback.seekToEnd();
  }, [playback]);

  const toggleAction = useCallback(
    (id: string): void => {
      setDeclined((prev) => {
        const next = new Set(prev);
        if (next.has(id)) {
          next.delete(id);
          // Re-approving a follow-up re-approves what it depends on.
          for (const dep of plan?.actions.find((a) => a.id === id)?.dependsOn ?? []) next.delete(dep);
        } else {
          next.add(id);
        }
        return next;
      });
    },
    [plan],
  );

  const setAllActions = useCallback(
    (approved: boolean): void => {
      setDeclined(approved || !plan ? EMPTY_SET : new Set(plan.actions.map((a) => a.id)));
    },
    [plan],
  );

  const setView = useCallback(
    (next: ViewMode): void => {
      setViewState(next);
      if (next === 'healed') {
        if (!planRequested) setPlanRequested(true);
        setTab('plan');
        playback.seekToEnd();
      }
    },
    [planRequested, playback],
  );

  const select = useCallback((id: NodeId | null): void => setSelectedId(id), []);

  const toggleKinds = useCallback((kinds: NodeKind[]): void => {
    setHiddenKinds((prev) => {
      const next = new Set(prev);
      const allHidden = kinds.every((k) => next.has(k));
      for (const k of kinds) {
        if (allHidden) next.delete(k);
        else next.add(k);
      }
      return next;
    });
  }, []);

  const name = loadedName && result ? loadedName : scenarioName(graph, shocks);

  const saveScenario = useCallback(
    async (label: string): Promise<SavedScenario> => {
      if (!data || !graph || !result || !envelope) throw new Error('There is no scenario to save yet.');
      const saved = await data.saveScenario({
        name: label.trim() || name,
        shocks,
        approvedActionIds: plan ? selectedActions : null,
        summary: { baseline: result.baseline.metrics, shocked: result.shocked.metrics, healed: healed?.metrics ?? null },
        referenceDate: graph.referenceDate,
        graphName: graph.name ?? null,
        origin: envelope.provenance.origin,
        projectKey: context?.projectKey ?? null,
      });
      setScenarios((prev) => [saved, ...prev.filter((s) => s.id !== saved.id)]);
      setLoadedName(saved.name);
      return saved;
    },
    [data, graph, result, envelope, shocks, plan, selectedActions, healed, name, context?.projectKey],
  );

  const deleteScenario = useCallback(
    async (id: string): Promise<void> => {
      if (!data) return;
      await data.deleteScenario(id);
      setScenarios((prev) => prev.filter((s) => s.id !== id));
    },
    [data],
  );

  const setDemoSeeded = useCallback((seeded: boolean): void => {
    setContext((prev) => (prev ? { ...prev, demoSeeded: seeded } : prev));
  }, []);

  return {
    status,
    error,
    data,
    context,
    envelope,
    graph,
    scope,
    nodes,
    index,
    layout,
    fragility,
    presets,
    shocks,
    result,
    scenarioName: name,
    playback,
    reducedMotion,
    planStatus,
    plan,
    selectedActions,
    declined,
    healed,
    healedGraph,
    baselineSnapshot,
    shownSnapshot,
    bar,
    view: effectiveView,
    tab,
    selectedId,
    hiddenKinds,
    overlay,
    query,
    matches,
    marks,
    impactMarks,
    healMarks,
    healEdges,
    ghosts,
    monteCarlo,
    healedMonteCarlo,
    scenarios,
    scenariosError,
    reload,
    switchToFallback,
    addShock,
    removeShock,
    clearShocks,
    applyPreset,
    loadScenario,
    requestPlan,
    toggleAction,
    setAllActions,
    setView,
    setTab,
    select,
    toggleKinds,
    setOverlay,
    setQuery,
    saveScenario,
    deleteScenario,
    setDemoSeeded,
  };
}

export const StudioContext = createContext<StudioModel | null>(null);

export function useStudioModel(): StudioModel {
  const model = useContext(StudioContext);
  if (!model) throw new Error('StudioContext is missing.');
  return model;
}
