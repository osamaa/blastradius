/**
 * The live canvas and everything that floats on it: search, filters, the view
 * switch, zoom controls, the hover card, the Blast Zone and the keyboard layer.
 *
 * The keyboard layer is a set of real buttons, one per node, moved with the
 * same camera transform as the canvas. They take no pointer events (the canvas
 * does the hit-testing) but they give every node a focus stop, a name for
 * screen readers and keys: arrows to move, Enter to inspect, B to break it.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { GraphNode, NodeId } from '../../../src/engine';
import { Icon, KindGlyph } from '../design/icons';
import { onThemeChange } from '../design/theme';
import { GraphView, type Scene } from '../graph/GraphView';
import { NODE_RADIUS } from '../graph/layout';
import { FILTER_GROUPS, KIND_LABEL, defaultShockFor, describeShock, nodeTitle, plural } from '../model/derive';
import { NodeFacts } from './NodeFacts';
import { useStudioModel, type ViewMode } from './useStudio';

const MAX_KEYBOARD_NODES = 400;

export function GraphCanvas() {
  const model = useStudioModel();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const layerRef = useRef<HTMLDivElement>(null);
  const zoneRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<GraphView | null>(null);
  const modelRef = useRef(model);
  modelRef.current = model;

  const [hoverId, setHoverId] = useState<NodeId | null>(null);
  const [zoneHot, setZoneHot] = useState(false);
  const [dragging, setDragging] = useState<NodeId | null>(null);
  const [zoneNote, setZoneNote] = useState<string | null>(null);
  const [rovingId, setRovingId] = useState<NodeId | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [activeMatch, setActiveMatch] = useState(0);

  const overZone = useCallback((clientX: number, clientY: number): boolean => {
    const rect = zoneRef.current?.getBoundingClientRect();
    return !!rect && clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom;
  }, []);

  // ----- The imperative view ------------------------------------------------
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const view = new GraphView(canvas, {
      onHover: setHoverId,
      onSelect: (id) => modelRef.current.select(id),
      onDragMove: (id, x, y) => {
        setDragging(id);
        setZoneHot(overZone(x, y));
      },
      onDrop: (id, x, y) => {
        setDragging(null);
        setZoneHot(false);
        if (!overZone(x, y)) return false;
        const m = modelRef.current;
        const shock = defaultShockFor(m.nodes.get(id));
        if (shock) {
          m.addShock(shock);
        } else {
          setZoneNote('Goals and pages cannot be broken directly. Drop a person, an epic, an issue or a team.');
        }
        return true;
      },
      onCamera: (transform) => {
        if (layerRef.current) layerRef.current.style.transform = transform;
      },
    });
    view.setPlayback(modelRef.current.playback);
    view.setInsets({ top: 84, right: 20, bottom: 84, left: 20 });
    viewRef.current = view;
    (window as unknown as { __blastradius?: unknown }).__blastradius = {
      perf: () => view.perf(),
      resetPerf: () => view.resetPerf(),
      point: (id: NodeId) => view.screenPoint(id),
    };
    const stopTheme = onThemeChange(() => view.refreshTheme());
    return () => {
      stopTheme();
      view.destroy();
      viewRef.current = null;
    };
  }, [overZone]);

  useEffect(() => {
    viewRef.current?.setReducedMotion(model.reducedMotion);
  }, [model.reducedMotion]);

  const chain = useMemo(() => {
    if (!model.result || !model.selectedId) return null;
    const impact = model.result.impacts.find((i) => i.nodeId === model.selectedId);
    if (!impact) return null;
    return impact.causalChain.filter((step) => step.fromId !== step.toId).map((step) => ({ fromId: step.fromId, toId: step.toId }));
  }, [model.result, model.selectedId]);

  const scene = useMemo<Scene>(
    () => ({
      graph: model.graph,
      layout: model.layout,
      hiddenKinds: model.hiddenKinds,
      matches: model.matches,
      selectedId: model.selectedId,
      overlay: model.overlay,
      marks: model.marks,
      mode: model.view,
      impacts: model.impactMarks,
      waves: model.result?.waves ?? null,
      ghosts: model.ghosts,
      heal: model.view === 'healed' ? model.healMarks : null,
      healEdges: model.view === 'healed' ? model.healEdges : [],
      chain,
    }),
    [
      model.graph,
      model.layout,
      model.hiddenKinds,
      model.matches,
      model.selectedId,
      model.overlay,
      model.marks,
      model.view,
      model.impactMarks,
      model.result,
      model.ghosts,
      model.healMarks,
      model.healEdges,
      chain,
    ],
  );

  useEffect(() => {
    viewRef.current?.setScene(scene);
  }, [scene]);

  useEffect(() => {
    if (!zoneNote) return;
    const timer = setTimeout(() => setZoneNote(null), 4200);
    return () => clearTimeout(timer);
  }, [zoneNote]);

  // ----- Keyboard layer -----------------------------------------------------
  const visibleNodes = useMemo(
    () => (model.graph?.nodes ?? []).filter((n) => !model.hiddenKinds.has(n.kind) && model.layout.positions.has(n.id)),
    [model.graph, model.hiddenKinds, model.layout],
  );
  const keyboardNodes = visibleNodes.length <= MAX_KEYBOARD_NODES ? visibleNodes : [];
  const roving = rovingId && keyboardNodes.some((n) => n.id === rovingId) ? rovingId : (keyboardNodes.find((n) => n.kind === 'person') ?? keyboardNodes[0])?.id ?? null;

  const describe = useCallback(
    (node: GraphNode): string => {
      const parts = [nodeTitle(node), KIND_LABEL[node.kind].one];
      if (node.key && node.kind !== 'person' && node.kind !== 'team' && !node.key.startsWith('ari:')) parts.push(node.key);
      const mark = model.marks.get(node.id);
      if (model.overlay && mark) {
        if (mark.spofCount > 0) parts.push(`single point of failure for ${plural(mark.spofCount, 'item')}`);
        if (mark.busFactor !== null && mark.busFactor <= 1 && node.kind !== 'goal') parts.push(`bus factor ${mark.busFactor}`);
        if (mark.divergent) parts.push('changed without an owner review');
      }
      if (mark?.score !== null && mark?.score !== undefined) parts.push(`Ship Confidence ${mark.score}`);
      const impact = model.view !== 'before' ? model.impactMarks?.get(node.id) : undefined;
      if (impact) parts.push(impact.epicentre ? `epicentre, ${impact.tag}` : `wave ${impact.wave}, ${impact.tag}`);
      const heal = model.view === 'healed' ? model.healMarks?.get(node.id) : undefined;
      if (heal) parts.push(`after the plan: ${heal.tag}`);
      return parts.join(', ');
    },
    [model.marks, model.overlay, model.view, model.impactMarks, model.healMarks],
  );

  const onNodeKey = (event: React.KeyboardEvent<HTMLButtonElement>, node: GraphNode): void => {
    const view = viewRef.current;
    if (!view) return;
    const arrows: Record<string, 'left' | 'right' | 'up' | 'down'> = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' };
    const direction = arrows[event.key];
    if (direction) {
      event.preventDefault();
      const next = view.neighbourInDirection(node.id, direction);
      if (next) {
        setRovingId(next);
        layerRef.current?.querySelector<HTMLButtonElement>(`[data-node-id="${CSS.escape(next)}"]`)?.focus({ preventScroll: true });
      }
      return;
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      model.select(node.id);
    } else if (event.key === 'b' || event.key === 'B' || event.key === 'Delete') {
      event.preventDefault();
      const shock = defaultShockFor(node);
      if (shock) model.addShock(shock);
      else setZoneNote('Goals and pages cannot be broken directly. Pick a person, an epic, an issue or a team.');
    } else if (event.key === 'Escape') {
      model.select(null);
    } else if (event.key === '+' || event.key === '=') {
      view.zoomBy(1.25);
    } else if (event.key === '-') {
      view.zoomBy(0.8);
    } else if (event.key === '0') {
      view.fit();
    }
  };

  // ----- Search ---------------------------------------------------------------
  const matchList = useMemo(() => {
    if (!model.matches || !model.graph) return [];
    return model.graph.nodes.filter((n) => model.matches!.has(n.id)).slice(0, 8);
  }, [model.matches, model.graph]);

  const goTo = (id: NodeId): void => {
    model.select(id);
    viewRef.current?.centerOn(id, true);
    setSearchOpen(false);
  };

  const onSearchKey = (event: React.KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveMatch((i) => Math.min(matchList.length - 1, i + 1));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveMatch((i) => Math.max(0, i - 1));
    } else if (event.key === 'Enter') {
      const pick = matchList[activeMatch] ?? matchList[0];
      if (pick) goTo(pick.id);
    } else if (event.key === 'Escape') {
      if (model.query) model.setQuery('');
      setSearchOpen(false);
    }
  };

  // ----- Hover card -----------------------------------------------------------
  const hoverNode = hoverId && !dragging ? model.nodes.get(hoverId) : undefined;
  const hoverPoint = hoverNode ? viewRef.current?.screenPoint(hoverNode.id) : null;
  const canvasWidth = canvasRef.current?.clientWidth ?? 0;
  const canvasHeight = canvasRef.current?.clientHeight ?? 0;

  const counts = useMemo(() => {
    const out = new Map<string, number>();
    for (const group of FILTER_GROUPS) out.set(group.id, (model.graph?.nodes ?? []).filter((n) => group.kinds.includes(n.kind)).length);
    return out;
  }, [model.graph]);

  const views: Array<{ id: ViewMode; label: string; enabled: boolean; hint: string }> = [
    { id: 'before', label: 'Before', enabled: true, hint: 'The org as it is today' },
    { id: 'shocked', label: 'Shocked', enabled: !!model.result, hint: model.result ? 'After the shock' : 'Break something first' },
    { id: 'healed', label: 'Healed', enabled: !!model.result, hint: model.result ? 'After the approved rescue plan' : 'Break something first' },
  ];

  const dragNode = dragging ? model.nodes.get(dragging) : undefined;
  const dragShock = defaultShockFor(dragNode);

  return (
    <section className="br-canvas" aria-label="Org graph">
      <canvas ref={canvasRef} className="br-canvas__surface" data-testid="graph-canvas" />

      <div className="br-canvas__keys" role="group" aria-label="Graph nodes. Arrow keys move between nodes, Enter inspects, B breaks the node.">
        <div ref={layerRef} className="br-canvas__keys-inner">
          {keyboardNodes.map((node) => {
            const at = model.layout.positions.get(node.id)!;
            const r = NODE_RADIUS[node.kind];
            const w = node.kind === 'team' ? r * 1.25 : r;
            const h = node.kind === 'team' ? r * 0.66 : r;
            return (
              <button
                key={node.id}
                type="button"
                className="br-node-key"
                data-node-id={node.id}
                data-kind={node.kind}
                tabIndex={node.id === roving ? 0 : -1}
                aria-label={describe(node)}
                aria-pressed={node.id === model.selectedId}
                style={{ left: at.x - w, top: at.y - h, width: w * 2, height: h * 2 }}
                onFocus={() => {
                  setRovingId(node.id);
                  viewRef.current?.setFocus(node.id);
                  viewRef.current?.ensureVisible(node.id);
                }}
                onBlur={() => viewRef.current?.setFocus(null)}
                onKeyDown={(event) => onNodeKey(event, node)}
                onClick={() => model.select(node.id)}
              />
            );
          })}
        </div>
      </div>

      <div className="br-canvas__top">
        <div className="br-search">
          <span className="br-search__icon">
            <Icon name="search" />
          </span>
          <input
            className="br-input br-search__input"
            type="search"
            placeholder="Search people, work, pages"
            aria-label="Search the graph"
            role="combobox"
            aria-expanded={searchOpen && matchList.length > 0}
            aria-controls="br-search-results"
            aria-autocomplete="list"
            value={model.query}
            onChange={(event) => {
              model.setQuery(event.target.value);
              setActiveMatch(0);
              setSearchOpen(true);
            }}
            onFocus={() => setSearchOpen(true)}
            onBlur={() => setTimeout(() => setSearchOpen(false), 120)}
            onKeyDown={onSearchKey}
          />
          {model.query && searchOpen ? (
            <ul className="br-search__results" id="br-search-results" role="listbox" aria-label="Matching nodes">
              {matchList.length === 0 ? <li className="br-search__none">Nothing matches "{model.query}".</li> : null}
              {matchList.map((node, i) => (
                <li key={node.id} role="option" aria-selected={i === activeMatch}>
                  <button type="button" className={`br-search__result${i === activeMatch ? ' is-active' : ''}`} onMouseDown={(e) => e.preventDefault()} onClick={() => goTo(node.id)} tabIndex={-1}>
                    <KindGlyph kind={node.kind} />
                    <span className="br-truncate">{nodeTitle(node)}</span>
                    {node.key && node.kind !== 'person' && node.kind !== 'team' && !node.key.startsWith('ari:') ? <span className="br-subtlest br-num">{node.key}</span> : null}
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>

        <div className="br-canvas__top-right">
          <button
            type="button"
            className="br-filter"
            aria-pressed={model.overlay}
            onClick={() => model.setOverlay(!model.overlay)}
            title="Bus-factor halos, divergence warnings and Ship Confidence on the graph"
          >
            <Icon name="eye" />
            <span>Fragility overlay</span>
          </button>
          <div className="br-seg" role="group" aria-label="Which state the graph shows">
            {views.map((v) => (
              <button
                key={v.id}
                type="button"
                className="br-seg__btn"
                aria-pressed={model.view === v.id}
                disabled={!v.enabled}
                title={v.hint}
                onClick={() => model.setView(v.id)}
                data-testid={`view-${v.id}`}
              >
                {v.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="br-legend" role="group" aria-label="Show or hide node types">
        <div className="br-eyebrow br-legend__title">Show</div>
          {FILTER_GROUPS.map((group) => {
            const hidden = group.kinds.every((k) => model.hiddenKinds.has(k));
            return (
              <button
                key={group.id}
                type="button"
                className="br-filter"
                aria-pressed={!hidden}
                onClick={() => model.toggleKinds(group.kinds)}
                title={hidden ? `Show ${group.label.toLowerCase()}` : `Hide ${group.label.toLowerCase()}`}
              >
                <span className="br-filter__glyphs">
                  {group.kinds.map((k) => (
                    <KindGlyph key={k} kind={k} />
                  ))}
                </span>
                <span>{group.label}</span>
                <span className="br-num br-filter__count">{counts.get(group.id) ?? 0}</span>
              </button>
            );
          })}
      </div>

      <div className="br-zoom" role="group" aria-label="Zoom">
        <button type="button" className="br-btn br-btn--outline br-btn--icon" onClick={() => viewRef.current?.zoomBy(1.25)} aria-label="Zoom in" title="Zoom in">
          <Icon name="plus" />
        </button>
        <button type="button" className="br-btn br-btn--outline br-btn--icon" onClick={() => viewRef.current?.zoomBy(0.8)} aria-label="Zoom out" title="Zoom out">
          <Icon name="minus" />
        </button>
        <button type="button" className="br-btn br-btn--outline br-btn--icon" onClick={() => viewRef.current?.fit()} aria-label="Fit to view" title="Fit to view">
          <Icon name="fit" />
        </button>
        <button type="button" className="br-btn br-btn--outline br-btn--icon" onClick={() => viewRef.current?.resetLayout()} aria-label="Reset layout" title="Put moved nodes back and fit">
          <Icon name="reset" />
        </button>
      </div>

      <div
        ref={zoneRef}
        className={`br-zone${dragging ? ' is-armed' : ''}${zoneHot ? ' is-hot' : ''}`}
        data-testid="blast-zone"
        aria-hidden="true"
      >
        <span className="br-zone__icon">
          <Icon name="wave" size={20} />
        </span>
        <span className="br-zone__text">
          <span className="br-zone__title">Blast Zone</span>
          <span className="br-zone__hint">
            {zoneNote
              ? zoneNote
              : dragNode
                ? dragShock
                  ? `Drop to simulate: ${describeShock(model.graph, dragShock)}`
                  : `${KIND_LABEL[dragNode.kind].many} cannot be broken directly`
                : 'Drag a person, epic or team here to break it'}
          </span>
        </span>
      </div>
      <div className="br-sr-only" role="status" aria-live="polite">
        {zoneNote ?? ''}
      </div>

      {hoverNode && hoverPoint ? (
        <div
          className="br-hover"
          style={{
            left: Math.max(12, Math.min(canvasWidth - 292, hoverPoint.x + hoverPoint.r + 14)),
            top: Math.max(84, Math.min(canvasHeight - 220, hoverPoint.y - 24)),
          }}
          role="tooltip"
        >
          <NodeFacts node={hoverNode} compact />
        </div>
      ) : null}
    </section>
  );
}
