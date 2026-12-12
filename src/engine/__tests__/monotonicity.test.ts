import { describe, expect, it } from 'vitest';
import { buildDemoOrg } from '../../data/demo-org';
import { buildSyntheticOrg } from '../../data/synthetic-org';
import { analyzeFragility } from '../fragility';
import { makeEdgeId } from '../graph';
import { mulberry32 } from '../prng';
import { simulate } from '../simulate';
import type { GoalOutlook, Metrics, OrgGraph, Shock, StateSnapshot } from '../types';
import { handGraph } from './helpers';

const EPS = 1e-9;

/** `after` must be no better than `before` on every measure the engine reports. */
function expectNoBetter(after: StateSnapshot, before: StateSnapshot, what: string): void {
  const worse: Array<keyof Metrics> = ['blockedItems', 'orphanedItems', 'orphanedDocs', 'projectedSlipDays', 'spofCount', 'atRiskGoals'];
  expect(after.metrics.shipConfidence, `${what}: overall Ship Confidence`).toBeLessThanOrEqual(before.metrics.shipConfidence);
  for (const key of worse) expect(after.metrics[key], `${what}: ${key}`).toBeGreaterThanOrEqual(before.metrics[key]);
  const byGoal = new Map<string, GoalOutlook>(before.goals.map((g) => [g.goalId, g]));
  for (const goal of after.goals) {
    const was = byGoal.get(goal.goalId)!;
    expect(goal.confidence.raw, `${what}: confidence of ${goal.goalId}`).toBeLessThanOrEqual(was.confidence.raw + EPS);
    expect(goal.projectedFinishDay, `${what}: finish of ${goal.goalId}`).toBeGreaterThanOrEqual(was.projectedFinishDay);
    for (const part of ['schedule', 'flow', 'resilience', 'docs', 'alignment'] as const) {
      expect(goal.confidence.components[part].value, `${what}: ${part} of ${goal.goalId}`).toBeLessThanOrEqual(was.confidence.components[part].value + EPS);
    }
  }
  for (const [id, entry] of Object.entries(after.schedule)) {
    const was = before.schedule[id];
    if (was) expect(entry.finishDay, `${what}: finish of ${id}`).toBeGreaterThanOrEqual(was.finishDay);
  }
}

function graphs(): Array<[string, OrgGraph]> {
  const out: Array<[string, OrgGraph]> = [
    ['hand graph', handGraph()],
    ['demo org', buildDemoOrg('2026-12-09')],
  ];
  for (let seed = 1; seed <= 12; seed++) {
    out.push([`synthetic #${seed}`, buildSyntheticOrg({ nodes: 60 + seed * 12, seed, sparsity: (seed % 4) * 0.12 })]);
  }
  return out;
}

const ids = (graph: OrgGraph, kind: string): string[] => graph.nodes.filter((n) => n.kind === kind).map((n) => n.id);

describe('Ship Confidence is monotone', () => {
  it('more blocked work never raises confidence (flagging items one after another)', () => {
    for (const [name, graph] of graphs()) {
      const rng = mulberry32(7);
      let current: OrgGraph = graph;
      let before = analyzeFragility(current);
      const open = graph.nodes.filter((n) => n.kind === 'issue' && n.status !== 'done' && n.status !== 'blocked').map((n) => n.id);
      for (let step = 0; step < 6 && open.length > 0; step++) {
        const target = open.splice(Math.floor(rng() * open.length), 1)[0]!;
        current = { ...current, nodes: current.nodes.map((n) => (n.id === target ? { ...n, status: 'blocked' as const } : n)) };
        const after = analyzeFragility(current);
        expectNoBetter(after, before, `${name}, flag ${target} as blocked`);
        expect(after.blockedItemIds).toContain(target);
        before = after;
      }
    }
  });

  it('a new dependency never raises confidence', () => {
    // Synthetic graphs only: their dependencies run from smaller to larger id, so a new edge in that
    // direction cannot close a cycle (an edge that closes a cycle is dropped, which is a different case).
    for (const [name, graph] of graphs().filter(([n]) => n.startsWith('synthetic'))) {
      const rng = mulberry32(11);
      const issues = ids(graph, 'issue').sort();
      let current: OrgGraph = graph;
      let before = analyzeFragility(current);
      for (let step = 0; step < 6; step++) {
        const a = Math.floor(rng() * issues.length);
        const b = Math.floor(rng() * issues.length);
        if (a === b) continue;
        const from = issues[Math.min(a, b)]!;
        const to = issues[Math.max(a, b)]!;
        current = { ...current, edges: [...current.edges, { id: `${makeEdgeId('blocks', from, to)}#extra${step}`, type: 'blocks', from, to, source: 'demo' }] };
        const after = analyzeFragility(current);
        expectNoBetter(after, before, `${name}, ${from} now blocks ${to}`);
        before = after;
      }
    }
  });

  it('every single shock leaves the org no better than the baseline', () => {
    for (const [name, graph] of graphs()) {
      const shocks: Shock[] = [
        ...ids(graph, 'person').slice(0, 8).map((personId): Shock => ({ type: 'remove_person', personId })),
        ...ids(graph, 'person').slice(0, 4).map((personId): Shock => ({ type: 'remove_person', personId, outOfOfficeDays: 7 })),
        ...ids(graph, 'team').slice(0, 4).map((teamId): Shock => ({ type: 'cut_capacity', teamId, percent: 50 })),
        ...ids(graph, 'epic').slice(0, 4).map((nodeId): Shock => ({ type: 'slip', nodeId, businessDays: 10 })),
        ...ids(graph, 'issue').slice(0, 4).map((nodeId): Shock => ({ type: 'slip', nodeId, businessDays: 10 })),
      ];
      for (const shock of shocks) {
        const result = simulate(graph, [shock]);
        expectNoBetter(result.shocked, result.baseline, `${name}, ${JSON.stringify(shock)}`);
      }
    }
  });

  it('a stronger shock is never better than a weaker one', () => {
    for (const [name, graph] of graphs()) {
      const team = ids(graph, 'team')[0];
      const epic = ids(graph, 'epic')[0];
      const person = ids(graph, 'person')[0];
      const ladders: Shock[][] = [];
      if (team) ladders.push([10, 25, 50, 75, 95].map((percent): Shock => ({ type: 'cut_capacity', teamId: team, percent })));
      if (epic) ladders.push([1, 5, 10, 20, 40].map((businessDays): Shock => ({ type: 'slip', nodeId: epic, businessDays })));
      if (person) ladders.push([1, 5, 10, 20].map((outOfOfficeDays): Shock => ({ type: 'remove_person', personId: person, outOfOfficeDays })));
      for (const ladder of ladders) {
        let previous = simulate(graph, []).shocked;
        for (const shock of ladder) {
          const next = simulate(graph, [shock]).shocked;
          expectNoBetter(next, previous, `${name}, ${JSON.stringify(shock)}`);
          previous = next;
        }
      }
    }
  });

  it('adding a shock to a compound scenario never helps', () => {
    for (const [name, graph] of graphs()) {
      const people = ids(graph, 'person');
      const pool: Shock[] = [
        { type: 'remove_person', personId: people[0]! },
        { type: 'remove_person', personId: people[1]! },
        { type: 'remove_person', personId: people[2]!, outOfOfficeDays: 5 },
        { type: 'cut_capacity', teamId: ids(graph, 'team')[0]!, percent: 50 },
        { type: 'slip', nodeId: ids(graph, 'epic')[0]!, businessDays: 5 },
        { type: 'slip', nodeId: ids(graph, 'issue')[0]!, businessDays: 5 },
      ];
      let applied: Shock[] = [];
      let previous = simulate(graph, applied).shocked;
      for (const shock of pool) {
        applied = [...applied, shock];
        const next = simulate(graph, applied).shocked;
        expectNoBetter(next, previous, `${name}, adding ${JSON.stringify(shock)}`);
        previous = next;
      }
    }
  });

  it('losing a doc review or the last author never raises confidence', () => {
    const graph = buildDemoOrg('2026-12-09');
    const before = analyzeFragility(graph);
    const unreviewed: OrgGraph = { ...graph, nodes: graph.nodes.map((n) => (n.kind === 'doc' ? { ...n, lastOwnerReview: null } : n)) };
    const after = analyzeFragility(unreviewed);
    expectNoBetter(after, before, 'no doc was ever reviewed');
    expect(after.metrics.divergentDocs).toBeGreaterThan(before.metrics.divergentDocs);
    expect(after.metrics.shipConfidence).toBeLessThan(before.metrics.shipConfidence);
    const authorless: OrgGraph = { ...graph, edges: graph.edges.filter((e) => !(e.type === 'contributed_to' && e.to?.startsWith('doc:')) && !(e.type === 'owned_by' && e.from.startsWith('doc:'))) };
    const orphaned = analyzeFragility(authorless);
    expectNoBetter(orphaned, before, 'docs with no author at all');
    expect(orphaned.metrics.orphanedDocs).toBe(7);
  });
});
