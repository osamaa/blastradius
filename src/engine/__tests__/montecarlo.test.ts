import { describe, expect, it } from 'vitest';
import { buildDemoOrg, DEMO_IDS, DEMO_PRESETS } from '../../data/demo-org';
import { simulate } from '../simulate';
import type { SlipDistribution } from '../types';
import { GraphBuilder, handGraph } from './helpers';

function expectOrdered(d: SlipDistribution): void {
  expect(d.p50).toBeLessThanOrEqual(d.p80);
  expect(d.p80).toBeLessThanOrEqual(d.p95);
  expect(d.p50).toBeGreaterThanOrEqual(0);
  expect(Number.isInteger(d.p50) && Number.isInteger(d.p80) && Number.isInteger(d.p95)).toBe(true);
  expect(d.missProbability).toBeGreaterThanOrEqual(0);
  expect(d.missProbability).toBeLessThanOrEqual(1);
  if (d.missProbability === 0) expect(d.p95).toBe(0);
  if (d.p50 > 0) expect(d.missProbability).toBeGreaterThanOrEqual(0.5);
}

describe('Monte Carlo mode', () => {
  const graph = buildDemoOrg('2026-12-09');
  const shocks = DEMO_PRESETS[0]!.shocks;

  it('is off unless asked for', () => {
    expect(simulate(graph, shocks).monteCarlo).toBeNull();
    expect(simulate(graph, shocks, { monteCarlo: false }).monteCarlo).toBeNull();
    expect(simulate(graph, shocks, { monteCarlo: {} }).monteCarlo).toMatchObject({ runs: 500, seed: 1 });
  });

  it('gives byte-identical output for the same seed', () => {
    const a = simulate(graph, shocks, { monteCarlo: { runs: 300, seed: 2026 } });
    const b = simulate(graph, shocks, { monteCarlo: { runs: 300, seed: 2026 } });
    expect(JSON.stringify(a.monteCarlo)).toBe(JSON.stringify(b.monteCarlo));
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    const named = simulate(graph, shocks, { monteCarlo: { runs: 300, seed: 'launch' } });
    expect(simulate(graph, shocks, { monteCarlo: { runs: 300, seed: 'launch' } }).monteCarlo).toEqual(named.monteCarlo);
  });

  it('gives a different sample for a different seed, with the same shape and a close answer', () => {
    const a = simulate(graph, shocks, { monteCarlo: { runs: 400, seed: 1 } }).monteCarlo!;
    const b = simulate(graph, shocks, { monteCarlo: { runs: 400, seed: 2 } }).monteCarlo!;
    expect(JSON.stringify(a)).not.toBe(JSON.stringify(b));
    expect(a.goals.map((g) => g.goalId)).toEqual(b.goals.map((g) => g.goalId));
    for (let i = 0; i < a.goals.length; i++) {
      expect(Math.abs(a.goals[i]!.shocked.p50 - b.goals[i]!.shocked.p50)).toBeLessThanOrEqual(2);
      expect(Math.abs(a.goals[i]!.shocked.mean - b.goals[i]!.shocked.mean)).toBeLessThan(1.5);
    }
  });

  it('does not change the deterministic part of the result', () => {
    const plain = simulate(graph, shocks);
    const sampled = simulate(graph, shocks, { monteCarlo: { runs: 50, seed: 9 } });
    expect({ ...sampled, monteCarlo: null }).toEqual(plain);
  });

  it('reports ordered percentiles and a miss probability per goal', () => {
    const mc = simulate(graph, shocks, { monteCarlo: { runs: 500, seed: 7 } }).monteCarlo!;
    expect(mc.runs).toBe(500);
    expect(mc.goals.map((g) => g.goalId).sort()).toEqual(Object.values(DEMO_IDS.goals).sort());
    for (const goal of mc.goals) {
      expectOrdered(goal.baseline);
      expectOrdered(goal.shocked);
      // Same draws for both states, so the shock can only add slip.
      expect(goal.shocked.p50).toBeGreaterThanOrEqual(goal.baseline.p50);
      expect(goal.shocked.p95).toBeGreaterThanOrEqual(goal.baseline.p95);
      expect(goal.shocked.mean).toBeGreaterThanOrEqual(goal.baseline.mean);
      expect(goal.shocked.missProbability).toBeGreaterThanOrEqual(goal.baseline.missProbability);
    }
    expectOrdered(mc.overall.baseline);
    expectOrdered(mc.overall.shocked);
    const worstGoal = Math.max(...mc.goals.map((g) => g.shocked.p95));
    expect(mc.overall.shocked.p95).toBeGreaterThanOrEqual(worstGoal);
  });

  it('shows the launch goal going from likely on time to certainly late', () => {
    const mc = simulate(graph, shocks, { monteCarlo: { runs: 500, seed: 7 } }).monteCarlo!;
    const launch = mc.goals.find((g) => g.goalId === DEMO_IDS.goals.launch)!;
    expect(launch.baseline.missProbability).toBeLessThan(0.2);
    expect(launch.baseline.p50).toBe(0);
    expect(launch.shocked.missProbability).toBe(1);
    expect(launch.shocked.p50).toBeGreaterThan(9); // estimates run over, so the median is worse than the deterministic 9
  });

  it('samples effort around the estimate: late more often than early, never below 80%', () => {
    // One 100-day item due on day 100: slip is the sampled overrun, at most 50 days.
    const single = new GraphBuilder().person('p:a').goal('g', { target: 100 }).epic('e:1', { goal: 'g' }).issue('i:1', { epic: 'e:1', assignee: 'p:a', effort: 100 }).build();
    const mc = simulate(single, [], { monteCarlo: { runs: 2000, seed: 4 } }).monteCarlo!;
    const d = mc.goals[0]!.baseline;
    expect(d.p95).toBeLessThanOrEqual(50);
    expect(d.p95).toBeGreaterThan(25);
    // Triangular(0.8, 1, 1.5): P(multiplier > 1) = 5/7 = 0.714
    expect(d.missProbability).toBeGreaterThan(0.66);
    expect(d.missProbability).toBeLessThan(0.76);
    // mean of max(0, m - 1) * 100 is about 11.4 days
    expect(d.mean).toBeGreaterThan(9.5);
    expect(d.mean).toBeLessThan(13.5);
    expect(mc.goals[0]!.shocked).toEqual(d); // no shocks: same draws, same distribution
  });

  it('has nothing to sample when no work is left', () => {
    const done = new GraphBuilder().person('p:a').goal('g', { target: 5 }).epic('e:1', { goal: 'g' }).issue('i:1', { epic: 'e:1', assignee: 'p:a', effort: 3, status: 'done' }).build();
    const mc = simulate(done, [], { monteCarlo: { runs: 100, seed: 1 } }).monteCarlo!;
    expect(mc.goals[0]!.baseline).toEqual({ p50: 0, p80: 0, p95: 0, mean: 0, missProbability: 0 });
  });

  it('clamps the number of runs and works on the hand graph', () => {
    expect(simulate(handGraph(), [], { monteCarlo: { runs: 0 } }).monteCarlo!.runs).toBe(500);
    expect(simulate(handGraph(), [], { monteCarlo: { runs: 1 } }).monteCarlo!.runs).toBe(1);
    expect(simulate(handGraph(), [], { monteCarlo: { runs: 2.9 } }).monteCarlo!.runs).toBe(2);
    const mc = simulate(handGraph(), [{ type: 'remove_person', personId: 'p:a' }], { monteCarlo: { runs: 300, seed: 3 } }).monteCarlo!;
    expect(mc.goals).toHaveLength(1);
    expect(mc.goals[0]!.shocked.missProbability).toBe(1);
    expect(mc.goals[0]!.shocked.p50).toBeGreaterThanOrEqual(8);
  });
});
