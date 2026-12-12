/**
 * Benchmark: run with `npm run bench`. Prints real timings and fails if the
 * demo org is not comfortably inside the 100 ms interaction budget.
 */
import { describe, expect, it } from 'vitest';
import { buildDemoOrg, DEMO_PRESETS } from '../src/data/demo-org';
import { buildSyntheticOrg } from '../src/data/synthetic-org';
import { analyzeFragility, proposeRebalance, simulate } from '../src/engine';
import type { OrgGraph, Shock } from '../src/engine';

// The project is type-checked without DOM or Node libraries so the engine cannot reach for an
// environment-specific API. The benchmark needs these two, which exist in both environments.
const { performance, console } = globalThis as unknown as {
  performance: { now(): number };
  console: { log(...args: unknown[]): void };
};

interface Timing {
  median: number;
  p95: number;
  max: number;
}

function time(fn: () => void, iterations: number, warmup: number): Timing {
  for (let i = 0; i < warmup; i++) fn();
  const samples: number[] = [];
  for (let i = 0; i < iterations; i++) {
    const start = performance.now();
    fn();
    samples.push(performance.now() - start);
  }
  samples.sort((a, b) => a - b);
  return {
    median: samples[Math.floor(samples.length / 2)]!,
    p95: samples[Math.min(samples.length - 1, Math.floor(samples.length * 0.95))]!,
    max: samples[samples.length - 1]!,
  };
}

const ms = (n: number): string => `${n.toFixed(2).padStart(8)} ms`;
const row = (label: string, t: Timing): string => `  ${label.padEnd(46)} median ${ms(t.median)}   p95 ${ms(t.p95)}   max ${ms(t.max)}`;

describe('benchmark', () => {
  it('demo org: simulate + proposeRebalance well under 100 ms (deterministic mode)', () => {
    const graph = buildDemoOrg('2026-12-09');
    console.log(`\nDemo org: ${graph.nodes.length} nodes, ${graph.edges.length} edges`);
    console.log(row('analyzeFragility', time(() => analyzeFragility(graph), 200, 30)));
    for (const preset of DEMO_PRESETS) {
      const simulateOnly = time(() => simulate(graph, preset.shocks), 200, 30);
      const result = simulate(graph, preset.shocks);
      const plan = proposeRebalance(graph, result);
      const rebalanceOnly = time(() => proposeRebalance(graph, result), 60, 10);
      const both = time(() => proposeRebalance(graph, simulate(graph, preset.shocks)), 60, 10);
      console.log(`\n  "${preset.name}" (${plan.actions.length} actions, ${plan.evaluations} plans evaluated)`);
      console.log(row('  simulate', simulateOnly));
      console.log(row('  proposeRebalance', rebalanceOnly));
      console.log(row('  simulate + proposeRebalance', both));
      // The budget is 100 ms; hold the engine to half of it so slower machines still pass.
      expect(both.median).toBeLessThan(50);
      expect(both.p95).toBeLessThan(100);
      expect(simulateOnly.median).toBeLessThan(10);
    }
  });

  it('demo org: Monte Carlo', () => {
    const graph = buildDemoOrg('2026-12-09');
    const shocks = DEMO_PRESETS[0]!.shocks;
    console.log('\nDemo org, Monte Carlo ("Lose the launch lead", baseline and shocked sampled together)');
    for (const runs of [200, 500, 2000]) {
      const t = time(() => simulate(graph, shocks, { monteCarlo: { runs, seed: 7 } }), 15, 3);
      console.log(row(`  simulate with ${runs} runs`, t));
      if (runs === 500) expect(t.median).toBeLessThan(100);
    }
  });

  it('synthetic 1,000-node org', () => {
    const graph: OrgGraph = buildSyntheticOrg({ nodes: 1000, seed: 42 });
    const count = (kind: string): number => graph.nodes.filter((n) => n.kind === kind).length;
    console.log(
      `\nSynthetic org: ${graph.nodes.length} nodes (${count('person')} people, ${count('epic')} epics, ${count('issue')} issues, ${count('doc')} docs, ${count('goal')} goals), ${graph.edges.length} edges`,
    );
    // The person with the most assigned work, a slipped epic and a team at half capacity.
    const load = new Map<string, number>();
    for (const e of graph.edges) if (e.type === 'assigned_to' && e.to) load.set(e.to, (load.get(e.to) ?? 0) + 1);
    const busiest = [...load.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]![0];
    const single: Shock[] = [{ type: 'remove_person', personId: busiest }];
    const compound: Shock[] = [
      ...single,
      { type: 'slip', nodeId: 'epic:0003', businessDays: 10 },
      { type: 'cut_capacity', teamId: 'team:0001', percent: 50 },
    ];
    console.log(row('analyzeFragility', time(() => analyzeFragility(graph), 30, 5)));
    const simSingle = time(() => simulate(graph, single), 30, 5);
    const simCompound = time(() => simulate(graph, compound), 30, 5);
    console.log(row('simulate (remove the busiest person)', simSingle));
    console.log(row('simulate (compound: 3 shocks)', simCompound));
    const result = simulate(graph, single);
    const plan = proposeRebalance(graph, result);
    const rebalance = time(() => proposeRebalance(graph, result), 5, 1);
    console.log(row('proposeRebalance', rebalance));
    console.log(`    ${result.impacts.length} impacted nodes, ${plan.actions.length} actions, ${plan.evaluations} plans evaluated, ${plan.unresolved.length} unresolved`);
    console.log(
      `    Ship Confidence ${plan.recovery.shipConfidence.baseline} -> ${plan.recovery.shipConfidence.shocked} -> ${plan.recovery.shipConfidence.healed}, slip ${plan.recovery.projectedSlipDays.baseline}d -> ${plan.recovery.projectedSlipDays.shocked}d -> ${plan.recovery.projectedSlipDays.healed}d`,
    );
    console.log(row('simulate with 200 Monte Carlo runs', time(() => simulate(graph, single, { monteCarlo: { runs: 200, seed: 7 } }), 5, 1)));
    expect(simSingle.median).toBeLessThan(100);
    expect(simCompound.median).toBeLessThan(100);
    expect(plan.metrics.healed.shipConfidence).toBeGreaterThanOrEqual(plan.metrics.shocked.shipConfidence);
    expect(rebalance.median).toBeLessThan(20000);
  }, 120000);
});
