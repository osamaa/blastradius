/**
 * A small, non-interactive shockwave preview: only the nodes a scenario hits,
 * laid out with the same layout and drawn by the same renderer as the Studio.
 * It never takes the wheel or the pointer, so the page around it keeps scrolling.
 */

import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import type { OrgGraph, SimulationResult } from '../../../src/engine';
import { Icon } from '../design/icons';
import { onReducedMotionChange, onThemeChange, prefersReducedMotion } from '../design/theme';
import { buildImpactMarks, ghostsOf, plural } from '../model/derive';
import { GraphView, type NodeMark, type Scene } from './GraphView';
import { computeLayout } from './layout';
import { Playback } from './playback';

const NO_KINDS: ReadonlySet<never> = new Set();
const NO_MARKS: ReadonlyMap<string, NodeMark> = new Map<string, NodeMark>();

export function MiniWave({ graph, result, height = 220 }: { graph: OrgGraph; result: SimulationResult; height?: number }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const viewRef = useRef<GraphView | null>(null);
  const playbackRef = useRef<Playback | null>(null);
  if (!playbackRef.current) playbackRef.current = new Playback();
  const playback = playbackRef.current;
  const play = useSyncExternalStore(playback.subscribe, playback.getSnapshot);

  // The subgraph the shockwave touches: every impacted node and the edges among them.
  const sub = useMemo<OrgGraph>(() => {
    const ids = new Set(result.impacts.map((i) => i.nodeId));
    return {
      schemaVersion: 1,
      referenceDate: graph.referenceDate,
      name: graph.name ?? null,
      nodes: graph.nodes.filter((n) => ids.has(n.id)),
      edges: graph.edges.filter((e) => ids.has(e.from) && typeof e.to === 'string' && ids.has(e.to)),
    };
  }, [graph, result]);

  const scene = useMemo<Scene>(
    () => ({
      graph: sub,
      // A short, wide strip: long lanes fold into several columns.
      layout: computeLayout(sub, { laneHeight: 250 }),
      hiddenKinds: NO_KINDS,
      matches: null,
      selectedId: null,
      overlay: false,
      marks: NO_MARKS,
      mode: 'shocked',
      impacts: buildImpactMarks(result),
      waves: result.waves,
      ghosts: ghostsOf(result.shocks),
      heal: null,
      healEdges: [],
      chain: null,
      compact: true,
    }),
    [sub, result],
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const view = new GraphView(canvas, { onHover: () => {}, onSelect: () => {}, onDragMove: () => {}, onDrop: () => false, onCamera: () => {} }, { interactive: false });
    view.setPlayback(playback);
    view.setInsets({ top: 10, right: 10, bottom: 10, left: 10 });
    view.setReducedMotion(prefersReducedMotion());
    playback.setReducedMotion(prefersReducedMotion());
    viewRef.current = view;
    const stopTheme = onThemeChange(() => view.refreshTheme());
    const stopMotion = onReducedMotionChange((reduced) => {
      view.setReducedMotion(reduced);
      playback.setReducedMotion(reduced);
    });
    return () => {
      stopTheme();
      stopMotion();
      view.destroy();
      viewRef.current = null;
    };
  }, [playback]);

  useEffect(() => {
    viewRef.current?.setScene(scene);
    playback.load(Math.max(0, result.waves.length - 1), true);
  }, [scene, result, playback]);

  const hit = result.impacts.filter((i) => i.wave > 0).length;
  const waves = Math.max(0, result.waves.length - 1);

  return (
    <figure className="br-mini" data-testid="mini-wave" data-done={play.done ? 'true' : 'false'}>
      <canvas
        ref={canvasRef}
        className="br-mini__canvas"
        style={{ height }}
        role="img"
        aria-label={`Shockwave preview: ${plural(hit, 'node')} hit in ${plural(waves, 'wave')}.`}
      />
      <figcaption className="br-mini__bar">
        <span className="br-mini__waves" aria-hidden="true">
          {[0, 1, 2, 3].slice(0, waves + 1).map((wave) => (
            <span key={wave} className={`br-wave__mark br-wave__mark--${wave}${play.done || wave <= play.wave ? '' : ' is-pending'}`}>
              {wave === 0 ? '!' : wave}
            </span>
          ))}
        </span>
        <span className="br-mini__status" role="status">
          {play.reduced ? 'All waves shown (motion is reduced)' : play.playing ? (play.wave === 0 ? 'Epicentre' : `Wave ${play.wave} of ${waves}`) : play.done ? `${plural(waves, 'wave')}, ${plural(hit, 'node')} hit` : 'Paused'}
        </span>
        <button type="button" className="br-btn br-btn--subtle br-btn--sm" onClick={() => playback.replay()} disabled={play.reduced} data-testid="mini-replay">
          <Icon name="replay" size={14} /> Replay
        </button>
      </figcaption>
    </figure>
  );
}
