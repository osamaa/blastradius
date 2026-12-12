/** Loading for the two small surfaces (issue panel, macro): data source, theme, context, graph, scenarios. */

import { useCallback, useEffect, useState } from 'react';
import { createData, createFallbackData } from '../data';
import type { AppContext, BlastRadiusData, GraphEnvelope, GraphScope, SavedScenario, Surface } from '../data/types';

export interface Boot {
  status: 'loading' | 'ready' | 'error';
  error: string | null;
  data: BlastRadiusData | null;
  context: AppContext | null;
  envelope: GraphEnvelope | null;
  scenarios: SavedScenario[];
  scope: GraphScope;
  reload(): void;
  switchToFallback(): void;
}

function messageOf(error: unknown): string {
  return error instanceof Error && error.message ? error.message : 'Something went wrong.';
}

export function useBoot(surface: Surface, options?: { scenarios?: boolean }): Boot {
  const wantScenarios = options?.scenarios === true;
  const [status, setStatus] = useState<Boot['status']>('loading');
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<BlastRadiusData | null>(null);
  const [context, setContext] = useState<AppContext | null>(null);
  const [envelope, setEnvelope] = useState<GraphEnvelope | null>(null);
  const [scenarios, setScenarios] = useState<SavedScenario[]>([]);

  const load = useCallback(
    async (source: BlastRadiusData): Promise<void> => {
      setStatus('loading');
      setError(null);
      try {
        const ctx = await source.getContext(surface);
        const scope: GraphScope = { projectKey: ctx.projectKey, issueKey: ctx.issueKey, contentId: ctx.contentId };
        const loaded = await source.loadGraph(scope);
        let saved: SavedScenario[] = [];
        if (wantScenarios) {
          try {
            saved = await source.listScenarios(scope);
          } catch {
            saved = [];
          }
        }
        setContext(ctx);
        setEnvelope(loaded);
        setScenarios(saved);
        setStatus('ready');
      } catch (e) {
        setError(messageOf(e));
        setStatus('error');
      }
    },
    [surface, wantScenarios],
  );

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const source = await createData();
      await source.initTheme();
      if (cancelled) return;
      setData(source);
      await load(source);
    })();
    return () => {
      cancelled = true;
    };
  }, [load]);

  const reload = useCallback((): void => {
    if (data) void load(data);
  }, [data, load]);

  const switchToFallback = useCallback((): void => {
    const fallback = createFallbackData(error);
    setData(fallback);
    void load(fallback);
  }, [error, load]);

  return {
    status,
    error,
    data,
    context,
    envelope,
    scenarios,
    scope: { projectKey: context?.projectKey ?? null, issueKey: context?.issueKey ?? null, contentId: context?.contentId ?? null },
    reload,
    switchToFallback,
  };
}
