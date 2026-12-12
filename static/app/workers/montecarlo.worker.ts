/**
 * Monte Carlo off the main thread. A plain module worker loaded from a file in
 * the same resource directory: no blob URL, no inline script, nothing fetched.
 * If the host refuses workers, the hook falls back to running the same call on
 * the main thread between frames (see useMonteCarlo.ts).
 */

import { simulate } from '../../../src/engine';
import type { Commitments, MonteCarloResult, OrgGraph, Shock } from '../../../src/engine';

export interface MonteCarloJob {
  id: number;
  graph: OrgGraph;
  shocks: Shock[];
  commitments: Commitments | null;
  runs: number;
  seed: number;
}

export interface MonteCarloAnswer {
  id: number;
  result: MonteCarloResult | null;
  error: string | null;
}

const scope = self as unknown as { onmessage: ((event: MessageEvent<MonteCarloJob>) => void) | null; postMessage(message: MonteCarloAnswer): void };

scope.onmessage = (event) => {
  const job = event.data;
  try {
    const result = simulate(job.graph, job.shocks, { commitments: job.commitments, monteCarlo: { runs: job.runs, seed: job.seed } });
    scope.postMessage({ id: job.id, result: result.monteCarlo, error: null });
  } catch (error) {
    scope.postMessage({ id: job.id, result: null, error: error instanceof Error ? error.message : 'Monte Carlo failed' });
  }
};
