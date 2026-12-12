import { describe, expect, it } from 'vitest';
import { analyzeFragility } from '../fragility';
import { diffMetrics, explainImpact, metricsBar, simulate } from '../simulate';
import type { ImpactedNode, SimulationResult } from '../types';
import { finishDays, GraphBuilder, handGraph } from './helpers';

const WORK = ['i:1', 'i:2', 'i:3', 'i:4', 'e:1', 'e:2', 'g'];

function impact(result: SimulationResult, id: string): ImpactedNode {
  const found = result.impacts.find((i) => i.nodeId === id);
  if (!found) throw new Error(`${id} is not impacted`);
  return found;
}

function waveOf(result: SimulationResult, n: number): string[] {
  return [...(result.waves.find((w) => w.wave === n)?.nodeIds ?? [])].sort();
}

describe('baseline schedule (hand-computed)', () => {
  const report = analyzeFragility(handGraph());

  it('projects every finish in business days', () => {
    // i:1 4d at full speed; i:4 queues behind it on p:a; i:2 waits for i:1; i:3 is 3d at half speed after i:2.
    expect(finishDays(report.schedule, WORK)).toEqual({ 'i:1': 4, 'i:4': 6, 'i:2': 10, 'i:3': 16, 'e:1': 10, 'e:2': 16, g: 16 });
    expect(report.schedule['i:4']!.startDay).toBe(4);
    expect(report.schedule['i:2']!.startDay).toBe(4);
    expect(report.schedule['i:3']!.startDay).toBe(10);
  });

  it('turns offsets into calendar dates that skip weekends', () => {
    // Reference date is Monday 2026-01-05; 16 business days later is Tuesday 2026-01-27.
    expect(report.schedule['g']!.finishDate).toBe('2026-01-27');
    expect(report.schedule['i:1']!.finishDate).toBe('2026-01-09');
    expect(report.goals[0]!.targetDate).toBe('2026-02-02');
    expect(report.goals[0]!.commitmentDay).toBe(20);
  });

  it('reports lateness against each node own due date', () => {
    expect(report.schedule['i:1']!.lateDays).toBe(0); // finishes day 4, due day 5
    expect(report.schedule['i:3']!.lateDays).toBe(0); // finishes day 16, due day 18
    expect(report.schedule['e:1']!.lateDays).toBeNull(); // no due date
    expect(report.metrics.projectedSlipDays).toBe(0);
    expect(report.metrics.blockedItems).toBe(0);
    expect(report.metrics.orphanedItems).toBe(0);
  });
});

describe('remove a person (hand-computed)', () => {
  const result = simulate(handGraph(), [{ type: 'remove_person', personId: 'p:a' }]);

  it('re-projects the schedule', () => {
    // i:1 waits 10 days for a new owner, then costs 4 x 1.5 = 6 days: 16.
    // i:4 likewise: 10 + 3 = 13. i:2 follows i:1: 22. i:3 follows i:2: 28.
    expect(finishDays(result.shocked.schedule, WORK)).toEqual({ 'i:1': 16, 'i:4': 13, 'i:2': 22, 'i:3': 28, 'e:1': 22, 'e:2': 28, g: 28 });
    expect(result.shocked.goals[0]!.slipDays).toBe(8); // day 28 against a target of day 20
    expect(result.shocked.goals[0]!.projectedFinishDate).toBe('2026-02-12');
  });

  it('counts the damage', () => {
    expect(result.shocked.metrics).toMatchObject({
      orphanedItems: 2, // i:1, i:4
      blockedItems: 2, // i:2 waits on an orphan, i:3 waits on i:2
      orphanedDocs: 1, // d:1 was written by p:a alone
      projectedSlipDays: 8,
      spofCount: 3, // e:1 (only p:b left), e:2 (only p:c left), d:1 (nobody)
      atRiskGoals: 1,
    });
    expect(result.baseline.metrics).toMatchObject({ orphanedItems: 0, blockedItems: 0, orphanedDocs: 0, projectedSlipDays: 0, spofCount: 2 });
    expect(result.shocked.orphanedItemIds).toEqual(['i:1', 'i:4']);
    expect(result.shocked.blockedItemIds).toEqual(['i:2', 'i:3']);
    expect(result.shocked.orphanedDocIds).toEqual(['d:1']);
  });

  it('puts every impacted node in the right wave', () => {
    expect(result.epicentres).toEqual(['p:a']);
    expect(waveOf(result, 0)).toEqual(['p:a']);
    expect(waveOf(result, 1)).toEqual(['d:1', 'e:1', 'i:1', 'i:4']); // what p:a held directly
    expect(waveOf(result, 2)).toEqual(['e:2', 'i:2']); // blocked by i:1; epic of i:4
    expect(waveOf(result, 3)).toEqual(['g', 'i:3']); // blocked by i:2; goal behind the epics
    expect(result.impacts).toHaveLength(9);
  });

  it('classifies each impact with its slip', () => {
    expect(impact(result, 'p:a')).toMatchObject({ kind: 'removed', severity: 'critical', wave: 0, slipDays: 0 });
    expect(impact(result, 'i:1')).toMatchObject({ kind: 'orphaned', wave: 1, slipDays: 12, severity: 'high' });
    expect(impact(result, 'i:4')).toMatchObject({ kind: 'orphaned', wave: 1, slipDays: 7, severity: 'medium' });
    expect(impact(result, 'e:1')).toMatchObject({ kind: 'orphaned', wave: 1, slipDays: 12 }); // lost its owner
    expect(impact(result, 'd:1')).toMatchObject({ kind: 'orphaned_doc', wave: 1, slipDays: 0, nodeKind: 'doc' });
    expect(impact(result, 'i:2')).toMatchObject({ kind: 'blocked', wave: 2, slipDays: 12, severity: 'high' });
    expect(impact(result, 'e:2')).toMatchObject({ kind: 'delayed', wave: 2, slipDays: 12 });
    expect(impact(result, 'i:3')).toMatchObject({ kind: 'blocked', wave: 3, slipDays: 12 });
    expect(impact(result, 'g')).toMatchObject({ kind: 'at_risk', wave: 3, slipDays: 12, severity: 'high', nodeKind: 'goal' });
  });

  it('explains a third-order impact step by step', () => {
    const chain = impact(result, 'i:3').causalChain;
    expect(chain.map((s) => [s.fromId, s.toId, s.edgeType])).toEqual([
      ['p:a', 'p:a', 'shock'],
      ['p:a', 'i:1', 'assigned_to'],
      ['i:1', 'i:2', 'blocks'],
      ['i:2', 'i:3', 'blocks'],
    ]);
    expect(chain[0]!.reason).toBe('p:a leaves the organisation.');
    expect(chain[1]!.reason).toBe('"i:1" was assigned to p:a and now has no owner.');
    expect(chain[2]!.reason).toBe('"i:2" cannot start until "i:1" is finished, which has no owner and now finishes 12 business days later.');
    expect(chain[3]!.reason).toBe('"i:3" cannot start until "i:2" is finished, which now finishes 12 business days later.');
    expect(chain[1]!.edgeIds).toEqual(['assigned_to:i:1->p:a']);
    expect(chain[2]!.edgeIds).toEqual(['blocks:i:1->i:2']);
    expect(explainImpact(result, 'i:3')).toEqual(chain.map((s) => s.reason));
    expect(explainImpact(result, 'p:b')).toEqual([]); // not impacted
  });

  it('explains the goal through late work, not through the lost epic owner', () => {
    const chain = impact(result, 'g').causalChain;
    expect(chain.map((s) => [s.fromId, s.toId, s.edgeType])).toEqual([
      ['p:a', 'p:a', 'shock'],
      ['p:a', 'i:1', 'assigned_to'],
      ['i:1', 'e:1', 'child_of'],
      ['e:1', 'g', 'supports'],
    ]);
    expect(chain[3]!.reason).toContain('8 business days past its commitment');
    // The epic itself is in wave 1 because it lost its owner.
    expect(impact(result, 'e:1').causalChain.map((s) => s.edgeType)).toEqual(['shock', 'owned_by']);
    expect(impact(result, 'e:1').causalChain[1]!.reason).toBe('"e:1" loses its accountable owner, p:a, and 1 of its work item loses its assignee.');
    expect(impact(result, 'd:1').causalChain[1]!.reason).toBe('p:a was the last active contributor to "d:1"; nobody who knows it is left.');
  });

  it('every chain starts at an epicentre and every step follows a real edge', () => {
    const edgeIds = new Set(handGraph().edges.map((e) => e.id));
    for (const node of result.impacts) {
      expect(node.causalChain.length).toBe(node.hop + 1);
      expect(node.causalChain[0]!.edgeType).toBe('shock');
      expect(result.epicentres).toContain(node.causalChain[0]!.toId);
      expect(node.causalChain[node.causalChain.length - 1]!.toId).toBe(node.nodeId);
      node.causalChain.slice(1).forEach((step, k) => {
        expect(step.fromId).toBe(node.causalChain[k]!.toId); // contiguous
        expect(step.edgeIds.length).toBeGreaterThan(0);
        for (const id of step.edgeIds) expect(edgeIds.has(id)).toBe(true);
      });
    }
  });

  it('orders the shockwave for animation', () => {
    expect(result.waves.map((w) => w.wave)).toEqual([0, 1, 2, 3]);
    expect(result.waves[0]!.edges).toEqual([]);
    const wave1 = result.waves[1]!.edges.map((e) => `${e.fromId}>${e.toId}`);
    expect(wave1).toEqual(['p:a>d:1', 'p:a>e:1', 'p:a>i:1', 'p:a>i:4']);
    const wave3 = result.waves[3]!.edges.map((e) => `${e.fromId}>${e.toId}:${e.primary ? 'primary' : 'also'}`);
    expect(wave3).toEqual(['e:1>g:primary', 'e:2>g:also', 'i:2>i:3:primary']);
    // Every node appears in exactly one wave.
    const all = result.waves.flatMap((w) => w.nodeIds);
    expect(new Set(all).size).toBe(all.length);
    expect(all.length).toBe(result.impacts.length);
  });

  it('provides the before / shocked diff', () => {
    expect(result.diff.projectedSlipDays).toEqual({ before: 0, after: 8, delta: 8, direction: 'worse' });
    expect(result.diff.orphanedItems.direction).toBe('worse');
    expect(result.diff.divergentDocs.direction).toBe('same');
    expect(result.diff.shipConfidence.direction).toBe('worse');
    expect(diffMetrics(result.shocked.metrics, result.baseline.metrics).shipConfidence.direction).toBe('better');
    const bar = metricsBar(result.baseline.metrics, result.shocked.metrics);
    expect(bar.map((r) => r.key)).toEqual(['shipConfidence', 'blockedItems', 'orphanedItems', 'orphanedDocs', 'projectedSlipDays', 'spofCount', 'atRiskGoals', 'divergentDocs']);
    expect(bar[0]).toMatchObject({ label: 'Ship Confidence', baseline: 93, shocked: 26, healed: null, higherIsBetter: true });
    expect(metricsBar(result.baseline.metrics, result.shocked.metrics, result.baseline.metrics)[0]!.healed).toBe(93);
  });
});

describe('out of office (hand-computed)', () => {
  const result = simulate(handGraph(), [{ type: 'remove_person', personId: 'p:a', outOfOfficeDays: 5 }]);

  it('stalls the work for the absence and nothing more', () => {
    // i:1 starts on day 5: 9. i:4 queues behind it: 11. i:2: 15. i:3: 21.
    expect(finishDays(result.shocked.schedule, WORK)).toEqual({ 'i:1': 9, 'i:4': 11, 'i:2': 15, 'i:3': 21, 'e:1': 15, 'e:2': 21, g: 21 });
    expect(result.shocked.metrics).toMatchObject({ orphanedItems: 0, orphanedDocs: 0, blockedItems: 2, projectedSlipDays: 1 });
    expect(result.shocked.stalledItemIds).toEqual(['i:1', 'i:4']);
    expect(impact(result, 'p:a')).toMatchObject({ kind: 'unavailable', severity: 'medium' });
    expect(impact(result, 'i:1')).toMatchObject({ kind: 'stalled', slipDays: 5, wave: 1 });
    expect(impact(result, 'i:1').causalChain[1]!.reason).toBe('"i:1" is assigned to p:a and stalls while they are away (5 business days).');
    expect(result.shocked.metrics.spofCount).toBe(result.baseline.metrics.spofCount); // nobody's knowledge is lost
    expect(result.impacts.some((i) => i.nodeId === 'd:1')).toBe(false);
  });

  it('gone beats out of office when both are asked for', () => {
    const both = simulate(handGraph(), [
      { type: 'remove_person', personId: 'p:a', outOfOfficeDays: 5 },
      { type: 'remove_person', personId: 'p:a' },
    ]);
    expect(both.shocked.schedule['g']!.finishDay).toBe(28);
    expect(both.shocked.stalledItemIds).toEqual([]);
  });
});

describe('slip (hand-computed)', () => {
  it('propagates an issue slip down the dependency chain', () => {
    const result = simulate(handGraph(), [{ type: 'slip', nodeId: 'i:1', businessDays: 3 }]);
    expect(finishDays(result.shocked.schedule, WORK)).toEqual({ 'i:1': 7, 'i:4': 6, 'i:2': 13, 'i:3': 19, 'e:1': 13, 'e:2': 19, g: 19 });
    expect(result.shocked.metrics.projectedSlipDays).toBe(0); // 19 is still inside the target of 20
    expect(result.shocked.metrics.blockedItems).toBe(2);
    expect(impact(result, 'i:1')).toMatchObject({ kind: 'slipped', wave: 0, slipDays: 3 });
    expect(waveOf(result, 1)).toEqual(['e:1', 'i:2']);
    expect(waveOf(result, 2)).toEqual(['g', 'i:3']);
    expect(waveOf(result, 3)).toEqual(['e:2']);
    expect(result.impacts.some((i) => i.nodeId === 'i:4')).toBe(false); // not on the path
    expect(impact(result, 'g')).toMatchObject({ kind: 'at_risk', severity: 'low', slipDays: 3 });
    // schedule 0.7857, flow 0.5, resilience 5/9, docs 1, alignment 1 => 72.26
    expect(result.shocked.metrics.shipConfidence).toBe(72);
  });

  it('shifts everything an epic hands over, but not the sequencing inside it', () => {
    const result = simulate(handGraph(), [{ type: 'slip', nodeId: 'e:1', businessDays: 5 }]);
    // i:1 4 -> 9. i:2 still starts on day 4 internally: 10 -> 15, not 20. i:3 follows i:2 across epics: 21.
    expect(finishDays(result.shocked.schedule, WORK)).toEqual({ 'i:1': 9, 'i:4': 6, 'i:2': 15, 'i:3': 21, 'e:1': 15, 'e:2': 21, g: 21 });
    expect(result.shocked.metrics.projectedSlipDays).toBe(1);
    expect(impact(result, 'e:1')).toMatchObject({ kind: 'slipped', wave: 0, slipDays: 5 });
    expect(impact(result, 'i:1')).toMatchObject({ wave: 1, slipDays: 5 });
    expect(impact(result, 'i:1').causalChain[1]!.reason).toBe('"i:1" is part of "e:1"; its remaining work shifts by 5 business days.');
    expect(impact(result, 'g').wave).toBe(1); // the slipped epic supports the goal directly
    expect(impact(result, 'i:3').wave).toBe(2);
    expect(impact(result, 'e:2').wave).toBe(3);
  });

  it('adds up two slips on the same node, and a longer slip is never better', () => {
    const twice = simulate(handGraph(), [
      { type: 'slip', nodeId: 'i:1', businessDays: 3 },
      { type: 'slip', nodeId: 'i:1', businessDays: 2 },
    ]);
    const once = simulate(handGraph(), [{ type: 'slip', nodeId: 'i:1', businessDays: 5 }]);
    expect(twice.shocked.schedule).toEqual(once.shocked.schedule);
    expect(once.shocked.schedule['g']!.finishDay).toBe(21);
    let previous = 101;
    for (const d of [0, 1, 5, 10, 20]) {
      const score = simulate(handGraph(), [{ type: 'slip', nodeId: 'i:1', businessDays: d }]).shocked.goals[0]!.confidence.raw;
      expect(score).toBeLessThanOrEqual(previous);
      previous = score;
    }
  });
});

describe('cut capacity (hand-computed)', () => {
  const result = simulate(handGraph(), [{ type: 'cut_capacity', teamId: 't:core', percent: 50 }]);

  it('halves the speed of the team', () => {
    // p:a and p:b at half speed: i:1 8, i:4 queues to 8 then 4 days: 12, i:2 8 + 12 = 20, i:3 26.
    expect(finishDays(result.shocked.schedule, WORK)).toEqual({ 'i:1': 8, 'i:4': 12, 'i:2': 20, 'i:3': 26, 'e:1': 20, 'e:2': 26, g: 26 });
    expect(result.shocked.metrics).toMatchObject({ projectedSlipDays: 6, blockedItems: 0, orphanedItems: 0 });
  });

  it('travels team -> member -> work -> epic -> goal', () => {
    expect(waveOf(result, 0)).toEqual(['t:core']);
    expect(waveOf(result, 1)).toEqual(['p:a', 'p:b']);
    expect(waveOf(result, 2)).toEqual(['i:1', 'i:2', 'i:4']);
    expect(waveOf(result, 3)).toEqual(['e:1', 'e:2', 'g', 'i:3']);
    expect(impact(result, 'g').hop).toBe(4); // folded into the last wave
    expect(impact(result, 'p:a')).toMatchObject({ kind: 'capacity_reduced', severity: 'high' });
    expect(impact(result, 'i:1')).toMatchObject({ kind: 'delayed', slipDays: 4 });
    expect(impact(result, 'p:a').causalChain[1]!.reason).toBe('p:a is a member of t:core; the time they have for this work drops from 5 to 2.5 days per week.');
    expect(impact(result, 'i:1').causalChain[2]!.reason).toBe('"i:1" is assigned to p:a, who now has 50% of their usual capacity.');
    const pa = result.shocked.workloads.find((w) => w.personId === 'p:a')!;
    expect(pa.capacityDaysPerWeek).toBe(2.5);
  });

  it('a deeper cut is never better, and the cut is clamped at 95%', () => {
    let previous = 0;
    for (const percent of [25, 50, 75]) {
      const finish = simulate(handGraph(), [{ type: 'cut_capacity', teamId: 't:core', percent }]).shocked.schedule['g']!.finishDay;
      expect(finish).toBeGreaterThanOrEqual(previous);
      previous = finish;
    }
    const total = simulate(handGraph(), [{ type: 'cut_capacity', teamId: 't:core', percent: 100 }]);
    expect(total.shocks).toEqual([{ type: 'cut_capacity', teamId: 't:core', percent: 95 }]);
    expect(Number.isFinite(total.shocked.schedule['g']!.finishDay)).toBe(true);
  });
});

describe('compound shocks', () => {
  it('combines a removal and a slip in one run', () => {
    const result = simulate(handGraph(), [
      { type: 'remove_person', personId: 'p:a' },
      { type: 'slip', nodeId: 'i:3', businessDays: 2 },
    ]);
    expect(result.epicentres).toEqual(['p:a', 'i:3']);
    expect(finishDays(result.shocked.schedule, WORK)).toEqual({ 'i:1': 16, 'i:4': 13, 'i:2': 22, 'i:3': 30, 'e:1': 22, 'e:2': 30, g: 30 });
    expect(result.shocked.metrics.projectedSlipDays).toBe(10);
    expect(waveOf(result, 0)).toEqual(['i:3', 'p:a']);
    expect(impact(result, 'i:3')).toMatchObject({ kind: 'slipped', wave: 0, slipDays: 14 });
  });

  it('is at least as bad as each shock alone, and does not depend on shock order', () => {
    const removal = { type: 'remove_person', personId: 'p:a' } as const;
    const cut = { type: 'cut_capacity', teamId: 't:other', percent: 50 } as const;
    const slip = { type: 'slip', nodeId: 'i:2', businessDays: 4 } as const;
    const all = simulate(handGraph(), [removal, cut, slip]);
    for (const single of [removal, cut, slip]) {
      const alone = simulate(handGraph(), [single]);
      expect(all.shocked.schedule['g']!.finishDay).toBeGreaterThanOrEqual(alone.shocked.schedule['g']!.finishDay);
      expect(all.shocked.metrics.shipConfidence).toBeLessThanOrEqual(alone.shocked.metrics.shipConfidence);
    }
    // i:1 16, i:2 22 + 4 = 26, i:3 at quarter speed (12 days): 38.
    expect(all.shocked.schedule['g']!.finishDay).toBe(38);
    const reordered = simulate(handGraph(), [slip, cut, removal]);
    expect(reordered.shocked).toEqual(all.shocked);
    expect(new Set(reordered.impacts.map((i) => `${i.nodeId}:${i.wave}:${i.kind}`))).toEqual(new Set(all.impacts.map((i) => `${i.nodeId}:${i.wave}:${i.kind}`)));
  });

  it('with no shocks nothing is impacted and shocked equals baseline', () => {
    const result = simulate(handGraph(), []);
    expect(result.impacts).toEqual([]);
    expect(result.waves).toEqual([]);
    expect(result.shocked).toEqual(result.baseline);
    expect(Object.values(result.diff).every((d) => d.direction === 'same')).toBe(true);
  });
});

describe('other schedule rules', () => {
  it('an epic that blocks an epic gates every item in it', () => {
    const graph = new GraphBuilder()
      .person('p:a')
      .person('p:b')
      .epic('e:1')
      .epic('e:2')
      .issue('i:1', { epic: 'e:1', assignee: 'p:a', effort: 5 })
      .issue('i:2', { epic: 'e:2', assignee: 'p:b', effort: 2 })
      .edge('blocks', 'e:1', 'e:2')
      .build();
    const report = analyzeFragility(graph);
    expect(report.schedule['i:2']).toMatchObject({ startDay: 5, finishDay: 7 });
    const result = simulate(graph, [{ type: 'slip', nodeId: 'i:1', businessDays: 4 }]);
    expect(result.shocked.schedule['i:2']!.finishDay).toBe(11);
    expect(impact(result, 'i:2').causalChain.map((s) => [s.fromId, s.toId, s.edgeType])).toEqual([
      ['i:1', 'i:1', 'shock'],
      ['i:1', 'e:1', 'child_of'],
      ['e:1', 'i:2', 'blocks'],
    ]);
    expect(impact(result, 'i:2').wave).toBe(2); // i:1 -> e:1 -> (blocks e:2) -> i:2
    expect(impact(result, 'i:2').causalChain[2]!.reason).toBe('"i:2" is part of "e:2", which is blocked by "e:1"; that now finishes 4 business days later.');
    expect(impact(result, 'i:2').causalChain[2]!.edgeIds).toEqual(['blocks:e:1->e:2', 'child_of:i:2->e:2']);
  });

  it('an item flagged blocked with no known blocker waits the external delay', () => {
    const graph = new GraphBuilder().person('p:a').issue('i:1', { assignee: 'p:a', effort: 2, status: 'blocked' }).build();
    const report = analyzeFragility(graph);
    expect(report.schedule['i:1']).toMatchObject({ startDay: 5, finishDay: 7 });
    expect(report.metrics.blockedItems).toBe(1);
  });

  it('done work takes no time and blocks nothing', () => {
    const graph = new GraphBuilder()
      .person('p:a')
      .issue('i:1', { assignee: 'p:a', effort: 9, status: 'done' })
      .issue('i:2', { assignee: 'p:a', effort: 2, blockedBy: ['i:1'] })
      .build();
    const report = analyzeFragility(graph);
    expect(report.schedule['i:1']!.finishDay).toBe(0);
    expect(report.schedule['i:2']).toMatchObject({ startDay: 0, finishDay: 2 });
  });

  it('removing somebody never makes their work finish earlier, even if they were very slow', () => {
    // p:slow delivers 0.5 days a week: 2 days of work take 20 business days.
    const graph = new GraphBuilder().person('p:slow', { capacity: 5, baseLoad: 4.5 }).issue('i:1', { assignee: 'p:slow', effort: 2 }).build();
    const result = simulate(graph, [{ type: 'remove_person', personId: 'p:slow' }]);
    expect(result.baseline.schedule['i:1']!.finishDay).toBe(20);
    expect(result.shocked.schedule['i:1']!.finishDay).toBe(30); // waits 10 days, then no faster than before
  });

  it('measures a goal without a target date against its own baseline projection', () => {
    const graph = new GraphBuilder()
      .person('p:a')
      .goal('g')
      .epic('e:1', { goal: 'g' })
      .issue('i:1', { epic: 'e:1', assignee: 'p:a', effort: 10 })
      .build();
    const result = simulate(graph, [{ type: 'slip', nodeId: 'i:1', businessDays: 6 }]);
    expect(result.baseline.goals[0]).toMatchObject({ targetDate: null, commitmentDay: 10, slipDays: 0 });
    expect(result.baseline.goals[0]!.confidence.components.schedule.value).toBe(1);
    expect(result.shocked.goals[0]).toMatchObject({ commitmentDay: 10, projectedFinishDay: 16, slipDays: 6 });
    expect(result.shocked.metrics.projectedSlipDays).toBe(6);
    // 16 days against 10 / 0.8 = 12.5 available: ratio 1.28 => (1.5 - 1.28) / 0.7
    expect(result.shocked.goals[0]!.confidence.components.schedule.value).toBeCloseTo(0.3143, 4);
  });

  it('with no goals, slip is measured on the epics', () => {
    const graph = new GraphBuilder().person('p:a').epic('e:1').issue('i:1', { epic: 'e:1', assignee: 'p:a', effort: 4 }).build();
    const result = simulate(graph, [{ type: 'remove_person', personId: 'p:a' }]);
    expect(result.baseline.metrics.projectedSlipDays).toBe(0);
    expect(result.shocked.metrics.projectedSlipDays).toBe(12); // 16 against a baseline of 4
    expect(result.shocked.metrics.shipConfidence).toBeLessThan(result.baseline.metrics.shipConfidence);
  });

  it('respects custom parameters', () => {
    const result = simulate(handGraph(), [{ type: 'remove_person', personId: 'p:a' }], {
      params: { orphanPickupDelayDays: 0, coldRampUpFactor: 2, maxWaves: 2 },
    });
    // i:1 now 4 x 2 = 8 with no wait; i:2 14; i:3 20.
    expect(result.shocked.schedule['g']!.finishDay).toBe(20);
    expect(Math.max(...result.impacts.map((i) => i.wave))).toBe(2);
    expect(impact(result, 'g')).toMatchObject({ wave: 2, hop: 3 });
    expect(result.params.coldRampUpFactor).toBe(2);
    expect(result.params.minVelocity).toBe(0.1); // untouched defaults survive
  });
});
