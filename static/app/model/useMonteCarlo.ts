/**
 * Monte Carlo for the current scenario, without blocking the canvas.
 *
 * First choice: a module worker loaded from a same-origin file. If the worker
 * cannot start or does not answer (a host CSP can refuse workers), the same
 * engine call runs on the main thread in an idle slot instead. Either way the
 * numbers are exactly `simulate(graph, shocks, { monteCarlo: { runs, seed } }).monteCarlo`.
 */

import { useEffect, useRef, useState } from 'react';
import { simulate } from '../../../src/engine';
import type { Commitments, MonteCarloResult, OrgGraph, Shock } from '../../../src/engine';
import type { MonteCarloAnswer, MonteCarloJob } from '../workers/montecarlo.worker';

export const MONTE_CARLO_RUNS = 500;
export const MONTE_CARLO_SEED = 7;
const WORKER_TIMEOUT_MS = 4000;

export interface MonteCarloState {
  status: 'idle' | 'running' | 'ready' | 'failed';
  result: MonteCarloResult | null;
  /** Where it ran, for the footnote. */
  ranOn: 'worker' | 'main thread' | null;
}

let sharedWorker: Worker | null = null;
let workerBroken = false;
let nextJobId = 1;

function getWorker(): Worker | null {
  if (workerBroken || typeof Worker === 'undefined') return null;
  if (sharedWorker) return sharedWorker;
  try {
    sharedWorker = new Worker(new URL('../workers/montecarlo.worker.ts', import.meta.url), { type: 'module' });
    return sharedWorker;
  } catch {
    workerBroken = true;
    return null;
  }
}

function giveUpOnWorker(): void {
  workerBroken = true;
  try {
    sharedWorker?.terminate();
  } catch {
    // Nothing to do.
  }
  sharedWorker = null;
}

function runOnWorker(job: Omit<MonteCarloJob, 'id'>, signal: { cancelled: boolean }): Promise<MonteCarloResult | null> {
  return new Promise((resolve, reject) => {
    const worker = getWorker();
    if (!worker) {
      reject(new Error('no worker'));
      return;
    }
    const id = nextJobId++;
    const done = (): void => {
      clearTimeout(timer);
      worker.removeEventListener('message', onMessage);
      worker.removeEventListener('error', onError);
    };
    const onMessage = (event: MessageEvent<MonteCarloAnswer>): void => {
      if (event.data?.id !== id) return;
      done();
      if (event.data.error) reject(new Error(event.data.error));
      else resolve(event.data.result);
    };
    const onError = (): void => {
      done();
      giveUpOnWorker();
      reject(new Error('worker error'));
    };
    const timer = setTimeout(() => {
      done();
      if (!signal.cancelled) giveUpOnWorker();
      reject(new Error('worker timeout'));
    }, WORKER_TIMEOUT_MS);
    worker.addEventListener('message', onMessage);
    worker.addEventListener('error', onError);
    worker.postMessage({ id, ...job } satisfies MonteCarloJob);
  });
}

function runOnMainThread(job: Omit<MonteCarloJob, 'id'>): Promise<MonteCarloResult | null> {
  return new Promise((resolve) => {
    // After the next paint, so the shockwave has started before this runs.
    setTimeout(() => {
      resolve(simulate(job.graph, job.shocks, { commitments: job.commitments, monteCarlo: { runs: job.runs, seed: job.seed } }).monteCarlo);
    }, 120);
  });
}

/**
 * `enabled` false keeps it idle. `commitments` pins the original plan when the
 * graph is a healed copy, so the healed distribution is measured against the
 * same dates.
 */
export function useMonteCarlo(graph: OrgGraph | null, shocks: readonly Shock[], commitments: Commitments | null, enabled: boolean): MonteCarloState {
  const [state, setState] = useState<MonteCarloState>({ status: 'idle', result: null, ranOn: null });
  const latest = useRef(0);

  useEffect(() => {
    if (!enabled || !graph || shocks.length === 0) {
      setState({ status: 'idle', result: null, ranOn: null });
      return;
    }
    const ticket = ++latest.current;
    const signal = { cancelled: false };
    const job = { graph, shocks: [...shocks], commitments, runs: MONTE_CARLO_RUNS, seed: MONTE_CARLO_SEED };
    setState((prev) => ({ status: 'running', result: prev.result, ranOn: prev.ranOn }));
    const finish = (result: MonteCarloResult | null, ranOn: 'worker' | 'main thread'): void => {
      if (signal.cancelled || ticket !== latest.current) return;
      setState(result ? { status: 'ready', result, ranOn } : { status: 'failed', result: null, ranOn: null });
    };
    runOnWorker(job, signal)
      .then((result) => finish(result, 'worker'))
      .catch(() => {
        if (signal.cancelled) return;
        runOnMainThread(job)
          .then((result) => finish(result, 'main thread'))
          .catch(() => finish(null, 'main thread'));
      });
    return () => {
      signal.cancelled = true;
    };
  }, [graph, shocks, commitments, enabled]);

  return state;
}
