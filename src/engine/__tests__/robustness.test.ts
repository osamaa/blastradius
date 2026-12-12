import { describe, expect, it } from 'vitest';
import { buildDemoOrg, DEMO_PRESETS } from '../../data/demo-org';
import { buildSyntheticOrg } from '../../data/synthetic-org';
import { analyzeFragility } from '../fragility';
import { buildIndex, emptyGraph } from '../graph';
import { applyPlan, evaluatePlan, proposeRebalance } from '../rebalance';
import { simulate } from '../simulate';
import type { OrgGraph, Shock } from '../types';
import { deepFreeze, GraphBuilder, handGraph, REF } from './helpers';

/** Run the whole pipeline; the test is that nothing throws and the numbers are finite. */
function runEverything(graph: OrgGraph, shocks: Shock[]): void {
  const report = analyzeFragility(graph);
  expect(Number.isFinite(report.metrics.shipConfidence)).toBe(true);
  const result = simulate(graph, shocks, { monteCarlo: { runs: 20, seed: 3 } });
  for (const metrics of [result.baseline.metrics, result.shocked.metrics]) {
    for (const value of Object.values(metrics)) expect(Number.isFinite(value)).toBe(true);
    expect(metrics.shipConfidence).toBeGreaterThanOrEqual(0);
    expect(metrics.shipConfidence).toBeLessThanOrEqual(100);
  }
  for (const entry of Object.values(result.shocked.schedule)) {
    expect(Number.isFinite(entry.finishDay)).toBe(true);
    expect(entry.finishDay).toBeGreaterThanOrEqual(0);
  }
  const plan = proposeRebalance(graph, result);
  for (const value of Object.values(plan.metrics.healed)) expect(Number.isFinite(value)).toBe(true);
  applyPlan(graph, plan);
  evaluatePlan(graph, result, plan, []);
  JSON.stringify(result);
  JSON.stringify(plan);
}

describe('sparse and malformed data never throw', () => {
  it('handles an empty graph', () => {
    const graph = emptyGraph(REF);
    const result = simulate(graph, []);
    expect(result.baseline.metrics).toEqual({
      shipConfidence: 100,
      blockedItems: 0,
      orphanedItems: 0,
      orphanedDocs: 0,
      projectedSlipDays: 0,
      spofCount: 0,
      atRiskGoals: 0,
      divergentDocs: 0,
    });
    expect(result.impacts).toEqual([]);
    expect(result.warnings).toEqual([]);
    runEverything(graph, [{ type: 'remove_person', personId: 'nobody' }]);
    const plan = proposeRebalance(graph, result);
    expect(plan.actions).toEqual([]);
    expect(plan.recovery.confidenceRecovered).toBe(1);
  });

  it('handles null, undefined and nonsense in place of a graph', () => {
    for (const bad of [null, undefined, {}, { nodes: 'x', edges: 7 }, { nodes: [null, 3, 'a', {}], edges: [null, {}, { type: 'blocks' }] }, []]) {
      const graph = bad as unknown as OrgGraph;
      expect(() => runEverything(graph, [])).not.toThrow();
      expect(simulate(graph, []).warnings.length).toBeGreaterThan(0);
    }
  });

  it('falls back to a default reference date and says so', () => {
    const graph = { ...handGraph(), referenceDate: 'someday' };
    const result = simulate(graph, []);
    expect(result.referenceDate).toBe('2026-01-05');
    expect(result.warnings).toContain('Missing or invalid referenceDate; using 2026-01-05.');
  });

  it('ignores edges with null, unknown or wrong-kind endpoints', () => {
    const graph = handGraph();
    const clean = simulate(graph, [{ type: 'remove_person', personId: 'p:a' }]);
    const noisy: OrgGraph = {
      ...graph,
      edges: [
        ...graph.edges,
        { id: 'x1', type: 'owned_by', from: 'e:2', to: null, source: 'teamwork-graph' }, // Teamwork Graph null owner
        { id: 'x2', type: 'assigned_to', from: 'i:1', to: 'p:ghost', source: 'jira' },
        { id: 'x3', type: 'blocks', from: 'i:404', to: 'i:1', source: 'jira' },
        { id: 'x4', type: 'member_of', from: 't:core', to: 'p:a', source: 'jira' }, // backwards
        { id: 'x5', type: 'blocks', from: 'i:1', to: 'i:1', source: 'jira' }, // self loop
        { id: 'x6', type: 'child_of', from: 'p:a', to: 'e:1', source: 'jira' },
        { id: 'x7', type: 'teleports' as never, from: 'i:1', to: 'i:2', source: 'jira' },
      ],
    };
    const result = simulate(noisy, [{ type: 'remove_person', personId: 'p:a' }]);
    expect(result.shocked).toEqual(clean.shocked);
    expect(result.impacts).toEqual(clean.impacts);
    expect(result.warnings).toEqual([
      'Ignored 1 malformed edge(s).',
      'Ignored 3 edge(s) pointing at a null or unknown node.',
      'Ignored 3 edge(s) connecting the wrong kinds of node.',
    ]);
  });

  it('keeps the first of duplicate nodes, edges and assignees', () => {
    const graph = handGraph();
    const doubled: OrgGraph = {
      ...graph,
      nodes: [...graph.nodes, { ...graph.nodes.find((n) => n.id === 'i:1')!, remainingEffortDays: 999 } as never],
      edges: [...graph.edges, { ...graph.edges[0]! }, { id: 'second-assignee', type: 'assigned_to', from: 'i:2', to: 'p:c', source: 'jira' }],
    };
    const result = simulate(doubled, []);
    expect(result.baseline.schedule['g']!.finishDay).toBe(16);
    expect(result.warnings).toEqual(['Ignored 1 node(s) with a duplicate id.', 'Ignored 1 extra assignee edge(s); a work item has one assignee.']);
  });

  it('gives edges without an id a stable one', () => {
    const graph = handGraph();
    const stripped = { ...graph, edges: graph.edges.map((e) => ({ ...e, id: undefined as unknown as string })) };
    const index = buildIndex(stripped);
    expect(index.edges.size).toBe(graph.edges.length);
    const result = simulate(stripped, [{ type: 'remove_person', personId: 'p:a' }]);
    expect(result.shocked.schedule).toEqual(simulate(graph, [{ type: 'remove_person', personId: 'p:a' }]).shocked.schedule);
    for (const impact of result.impacts) for (const step of impact.causalChain) for (const id of step.edgeIds) expect(index.edges.has(id)).toBe(true);
  });

  it('applies documented defaults to nodes that carry nothing but an id', () => {
    const graph: OrgGraph = {
      schemaVersion: 1,
      referenceDate: REF,
      nodes: [
        { id: 'p', kind: 'person', label: 'p', source: 'jira' },
        { id: 'i:owned', kind: 'issue', label: 'owned', source: 'jira' },
        { id: 'i:unowned', kind: 'issue', label: 'unowned', source: 'jira' },
        { id: 'i:weird', kind: 'issue', label: 'weird', source: 'jira', remainingEffortDays: -4, status: 'nonsense' as never, priority: 'urgent' as never, dueDate: 'tomorrow' },
        { id: 'e:lonely', kind: 'epic', label: 'lonely', source: 'jira' },
        { id: 'd', kind: 'doc', label: 'd', source: 'confluence' },
        { id: 'g', kind: 'goal', label: 'g', source: 'teamwork-graph' },
        { id: 't', kind: 'team', label: 't', source: 'teamwork-graph' },
      ],
      edges: [{ id: 'a', type: 'assigned_to', from: 'i:owned', to: 'p', source: 'jira' }],
    };
    const report = analyzeFragility(graph);
    // Default effort 3 days at a default 5 days per week.
    expect(report.schedule['i:owned']).toMatchObject({ startDay: 0, finishDay: 3, lateDays: null });
    // Unowned: waits 10 days for an owner, then 3 x 1.5 = 4.5 days.
    expect(report.schedule['i:unowned']!.finishDay).toBe(15);
    expect(report.schedule['i:weird']!.finishDay).toBe(15); // bad effort, status, priority and date fall back to defaults
    // A childless epic is a work item of its own with a default effort of 5 days: 10 + 7.5.
    expect(report.schedule['e:lonely']!.finishDay).toBe(18);
    expect(report.schedule['g']!.finishDay).toBe(0); // isolated goal: nothing to do
    expect(report.orphanedItemIds).toEqual(['e:lonely', 'i:unowned', 'i:weird']);
    expect(report.orphanedDocIds).toEqual(['d']);
    expect(report.goals[0]).toMatchObject({ targetDate: null, slipDays: 0 });
    expect(report.goals[0]!.confidence.score).toBe(100);
    expect(report.workloads[0]).toMatchObject({ capacityDaysPerWeek: 5, baseLoadDaysPerWeek: 0, assignedEffortDays: 3 });
    runEverything(graph, [{ type: 'remove_person', personId: 'p' }]);
  });

  it('skips invalid shocks and reports them', () => {
    const shocks = [
      { type: 'remove_person', personId: 'p:nope' },
      { type: 'remove_person', personId: 'i:1' },
      { type: 'slip', nodeId: 'g', businessDays: 5 },
      { type: 'slip', nodeId: 'i:1', businessDays: -3 },
      { type: 'slip', nodeId: 'i:1', businessDays: Number.NaN },
      { type: 'cut_capacity', teamId: 'p:a', percent: 50 },
      { type: 'cut_capacity', teamId: 't:core', percent: 0 },
      { type: 'meteor' },
      null,
    ] as unknown as Shock[];
    const result = simulate(handGraph(), shocks);
    expect(result.shocks).toEqual([]);
    expect(result.impacts).toEqual([]);
    expect(result.shocked).toEqual(result.baseline);
    expect(result.warnings).toHaveLength(9);
    expect(() => simulate(handGraph(), 'boom' as unknown as Shock[])).not.toThrow();
    const inactive = new GraphBuilder().person('p:x', { active: false }).build();
    expect(simulate(inactive, [{ type: 'remove_person', personId: 'p:x' }]).warnings).toEqual(['Ignored remove_person: p:x is already inactive.']);
  });

  it('breaks dependency cycles deterministically', () => {
    const graph = new GraphBuilder()
      .person('p:a')
      .goal('g', { target: 30 })
      .epic('e:1', { goal: 'g' })
      .issue('i:1', { epic: 'e:1', assignee: 'p:a', effort: 2, due: 1, blockedBy: ['i:3'] })
      .issue('i:2', { epic: 'e:1', assignee: 'p:a', effort: 2, due: 2, blockedBy: ['i:1'] })
      .issue('i:3', { epic: 'e:1', assignee: 'p:a', effort: 2, due: 3, blockedBy: ['i:2'] })
      .edge('blocks', 'e:1', 'i:1') // an epic blocking its own child is a cycle too
      .build();
    const result = simulate(graph, [{ type: 'remove_person', personId: 'p:a' }]);
    // Nodes are visited in id order, so the edges that close a cycle are always the same two.
    expect(result.warnings.filter((w) => w.startsWith('Dependency cycle'))).toEqual([
      'Dependency cycle: ignoring that e:1 blocks i:1.',
      'Dependency cycle: ignoring that i:1 blocks i:2.',
    ]);
    // What is left is i:2 -> i:3 -> i:1. p:a's queue is i:1, i:2, i:3 by due date.
    expect(result.baseline.schedule['i:2']).toMatchObject({ startDay: 2, finishDay: 4 }); // queued behind i:1's 2 days
    expect(result.baseline.schedule['i:3']).toMatchObject({ startDay: 4, finishDay: 6 }); // after i:2
    expect(result.baseline.schedule['i:1']).toMatchObject({ startDay: 6, finishDay: 8 }); // after i:3
    expect(Number.isFinite(result.shocked.schedule['g']!.finishDay)).toBe(true);
    expect(simulate(graph, [{ type: 'remove_person', personId: 'p:a' }])).toEqual(result);
    runEverything(graph, [{ type: 'slip', nodeId: 'i:2', businessDays: 5 }]);
  });

  it('survives large random graphs with cycles and heavy sparsity', () => {
    for (const seed of [1, 2, 3, 4, 5, 6]) {
      const graph = buildSyntheticOrg({ nodes: 120, seed, sparsity: seed / 8, cycles: true });
      const person = graph.nodes.find((n) => n.kind === 'person')!.id;
      const team = graph.nodes.find((n) => n.kind === 'team')!.id;
      const epic = graph.nodes.find((n) => n.kind === 'epic')!.id;
      expect(() =>
        runEverything(graph, [
          { type: 'remove_person', personId: person },
          { type: 'cut_capacity', teamId: team, percent: 50 },
          { type: 'slip', nodeId: epic, businessDays: 10 },
        ]),
      ).not.toThrow();
    }
  });

  it('handles a 3,000-item dependency chain without overflowing the stack', () => {
    const b = new GraphBuilder().person('p:a');
    for (let i = 0; i < 3000; i++) b.issue(`i:${String(i).padStart(4, '0')}`, { assignee: 'p:a', effort: 1, ...(i > 0 ? { blockedBy: [`i:${String(i - 1).padStart(4, '0')}`] } : {}) });
    const result = simulate(b.build(), [{ type: 'slip', nodeId: 'i:0000', businessDays: 2 }]);
    expect(result.baseline.schedule['i:2999']!.finishDay).toBe(3000);
    expect(result.shocked.schedule['i:2999']!.finishDay).toBe(3002);
    expect(result.impacts.find((i) => i.nodeId === 'i:2999')).toMatchObject({ wave: 3, hop: 2999 });
  });
});

describe('purity', () => {
  it('never mutates the graph, the shocks or the simulation result', () => {
    const cases: Array<[OrgGraph, Shock[]]> = [
      [handGraph(), [{ type: 'remove_person', personId: 'p:a' }]],
      ...DEMO_PRESETS.map((p): [OrgGraph, Shock[]] => [buildDemoOrg('2026-12-09'), p.shocks.map((s) => ({ ...s }))]),
      [buildSyntheticOrg({ nodes: 150, seed: 11 }), [{ type: 'remove_person', personId: 'person:0003' }]],
    ];
    for (const [graph, shocks] of cases) {
      const before = JSON.stringify(graph);
      deepFreeze(graph);
      deepFreeze(shocks);
      analyzeFragility(graph);
      const result = simulate(graph, shocks, { monteCarlo: { runs: 30, seed: 1 } });
      const resultBefore = JSON.stringify(result);
      deepFreeze(result);
      const plan = proposeRebalance(graph, result);
      const planBefore = JSON.stringify(plan);
      deepFreeze(plan);
      const applied = applyPlan(graph, plan);
      evaluatePlan(graph, result, plan, plan.actions.slice(0, 2).map((a) => a.id));
      expect(JSON.stringify(graph)).toBe(before);
      expect(JSON.stringify(result)).toBe(resultBefore);
      expect(JSON.stringify(plan)).toBe(planBefore);
      // The healed graph is a real copy: changing it does not reach the input.
      expect(applied.graph).not.toBe(graph);
      if (applied.graph.nodes.length > 0) {
        expect(Object.isFrozen(applied.graph.nodes[0])).toBe(false);
        applied.graph.nodes[0]!.label = 'changed';
        expect(graph.nodes[0]!.label).not.toBe('changed');
      }
    }
  });
});

describe('determinism', () => {
  it('returns deep-equal, byte-identical results on repeated runs', () => {
    const graph = buildDemoOrg('2026-12-09');
    for (const preset of DEMO_PRESETS) {
      const options = { monteCarlo: { runs: 200, seed: 42 } };
      const first = simulate(graph, preset.shocks, options);
      const second = simulate(buildDemoOrg('2026-12-09'), preset.shocks, options);
      expect(second).toEqual(first);
      expect(JSON.stringify(second)).toBe(JSON.stringify(first));
      const planA = proposeRebalance(graph, first);
      const planB = proposeRebalance(buildDemoOrg('2026-12-09'), second);
      expect(planB).toEqual(planA);
      expect(JSON.stringify(planB)).toBe(JSON.stringify(planA));
    }
  });

  it('does not depend on the order of nodes and edges in the input', () => {
    const graph = buildDemoOrg('2026-12-09');
    const shuffled: OrgGraph = { ...graph, nodes: [...graph.nodes].reverse(), edges: [...graph.edges].reverse() };
    const rotated: OrgGraph = { ...graph, nodes: [...graph.nodes.slice(17), ...graph.nodes.slice(0, 17)], edges: [...graph.edges.slice(40), ...graph.edges.slice(0, 40)] };
    for (const preset of DEMO_PRESETS) {
      const options = { monteCarlo: { runs: 100, seed: 5 } };
      const reference = simulate(graph, preset.shocks, options);
      expect(simulate(shuffled, preset.shocks, options)).toEqual(reference);
      expect(simulate(rotated, preset.shocks, options)).toEqual(reference);
      expect(proposeRebalance(shuffled, reference).actions).toEqual(proposeRebalance(graph, reference).actions);
    }
  });

  it('survives a JSON round trip of the graph and of the results', () => {
    const graph = buildDemoOrg('2026-12-09');
    const copy = JSON.parse(JSON.stringify(graph)) as OrgGraph;
    const result = simulate(graph, DEMO_PRESETS[0]!.shocks, { monteCarlo: { runs: 50, seed: 2 } });
    expect(simulate(copy, DEMO_PRESETS[0]!.shocks, { monteCarlo: { runs: 50, seed: 2 } })).toEqual(result);
    const revived = JSON.parse(JSON.stringify(result)) as typeof result;
    expect(revived).toEqual(result);
    expect(proposeRebalance(copy, revived)).toEqual(proposeRebalance(graph, result));
  });
});
