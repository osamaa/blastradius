import { describe, expect, it } from 'vitest';
import { addCalendarDaysIso } from '../dates';
import { analyzeFragility } from '../fragility';
import { simulate } from '../simulate';
import type { BusFactorEntry, FragilityReport } from '../types';
import { day, GraphBuilder, handGraph, REF } from './helpers';

function busFactor(report: { busFactors: BusFactorEntry[] }, id: string): BusFactorEntry {
  const found = report.busFactors.find((b) => b.nodeId === id);
  if (!found) throw new Error(`no bus factor for ${id}`);
  return found;
}

describe('bus factor (hand-computed)', () => {
  const report = analyzeFragility(handGraph());

  it('weighs ownership, open assignments and contributions', () => {
    // e:1: p:a owns it (3) and has one open item (3); p:b has one open item (3). 6 of 9 => one person holds 67%.
    expect(busFactor(report, 'e:1')).toMatchObject({ kind: 'epic', busFactor: 1 });
    expect(busFactor(report, 'e:1').holders).toEqual([
      { personId: 'p:a', points: 6, share: 0.6667 },
      { personId: 'p:b', points: 3, share: 0.3333 },
    ]);
    // e:2: p:a 3, p:c 3. Nobody holds more than half, so it takes two departures.
    expect(busFactor(report, 'e:2').busFactor).toBe(2);
    // d:1: one author. d:2: two equal authors.
    expect(busFactor(report, 'd:1')).toMatchObject({ kind: 'doc', busFactor: 1 });
    expect(busFactor(report, 'd:1').holders).toEqual([{ personId: 'p:a', points: 5, share: 1 }]);
    expect(busFactor(report, 'd:2').busFactor).toBe(2);
    // goal: the points of both epics: p:a 9, p:b 3, p:c 3 => p:a holds 60%.
    expect(busFactor(report, 'g')).toMatchObject({ kind: 'goal', busFactor: 1 });
    expect(busFactor(report, 'g').holders[0]).toEqual({ personId: 'p:a', points: 9, share: 0.6 });
  });

  it('lists each single point of failure with what they hold', () => {
    expect(report.spofs).toHaveLength(1);
    const spof = report.spofs[0]!;
    expect(spof.personId).toBe('p:a');
    expect(spof.holds.map((h) => [h.nodeId, h.kind, h.sole])).toEqual([
      ['d:1', 'doc', true],
      ['e:1', 'epic', false],
      ['g', 'goal', false],
    ]);
    expect(spof.holds[0]!.reason).toBe('Only active contributor to "d:1".');
    expect(spof.holds[1]!.reason).toBe('Carries 67% of epic "e:1".');
    expect(spof.criticality).toBe(6); // three medium-priority units
    expect(report.metrics.spofCount).toBe(2); // epics and docs only: e:1 and d:1
  });

  it('counts a bus factor of exactly 50/50 as two, and three equal authors as two', () => {
    const graph = new GraphBuilder()
      .person('p:a')
      .person('p:b')
      .person('p:c')
      .person('p:d')
      .doc('d:two', { contributors: [['p:a', 4], ['p:b', 4]] })
      .doc('d:three', { contributors: [['p:a', 1], ['p:b', 1], ['p:c', 1]] })
      .doc('d:four', { contributors: [['p:a', 1], ['p:b', 1], ['p:c', 1], ['p:d', 1]] })
      .doc('d:lead', { contributors: [['p:a', 6], ['p:b', 2], ['p:c', 2]] })
      .doc('d:none')
      .build();
    const r = analyzeFragility(graph);
    expect(busFactor(r, 'd:two').busFactor).toBe(2);
    expect(busFactor(r, 'd:three').busFactor).toBe(2);
    expect(busFactor(r, 'd:four').busFactor).toBe(3); // two of four hold exactly half, not more
    expect(busFactor(r, 'd:lead').busFactor).toBe(1);
    expect(busFactor(r, 'd:none')).toMatchObject({ busFactor: 0, holders: [] });
    expect(r.orphanedDocIds).toEqual(['d:none']);
  });

  it('ignores stale contributions and inactive people', () => {
    const fresh = addCalendarDaysIso(REF, -30);
    const stale = addCalendarDaysIso(REF, -400);
    const graph = new GraphBuilder()
      .person('p:a')
      .person('p:b')
      .person('p:gone', { active: false })
      .doc('d:1', { contributors: [['p:a', 2, fresh], ['p:b', 9, stale], ['p:gone', 9, fresh]] })
      .build();
    const r = analyzeFragility(graph);
    expect(busFactor(r, 'd:1').holders).toEqual([{ personId: 'p:a', points: 2, share: 1 }]);
    const wide = analyzeFragility(graph, { params: { contributorActiveWindowDays: 1000 } });
    expect(busFactor(wide, 'd:1').holders.map((h) => h.personId)).toEqual(['p:b', 'p:a']);
  });

  it('a removal never raises a bus factor: knowledge that left counts as lost', () => {
    // 60 / 20 / 20: one person holds most of it. Naively, removing them leaves a healthy-looking 50/50.
    const graph = new GraphBuilder()
      .person('p:a')
      .person('p:b')
      .person('p:c')
      .doc('d:1', { contributors: [['p:a', 6], ['p:b', 2], ['p:c', 2]] })
      .build();
    const result = simulate(graph, [{ type: 'remove_person', personId: 'p:a' }]);
    expect(busFactor(result.baseline, 'd:1').busFactor).toBe(1);
    const after = busFactor(result.shocked, 'd:1');
    expect(after.busFactor).toBe(1); // 60% is already gone: any further loss is past the halfway mark
    expect(after.holders).toEqual([
      { personId: 'p:b', points: 2, share: 0.2 }, // still 20% of what was known, not 50%
      { personId: 'p:c', points: 2, share: 0.2 },
    ]);
    expect(result.shocked.orphanedDocIds).toEqual([]);
    const doc = result.impacts.find((i) => i.nodeId === 'd:1')!;
    expect(doc).toMatchObject({ kind: 'knowledge_loss', wave: 1 });
    expect(doc.causalChain[1]!.reason).toBe('p:a held 60% of the knowledge of "d:1"; it now rests on the remaining contributors.');
    // Removing a minor author of the same doc costs nothing visible: bus factor stays 1 and p:a still holds it.
    const minor = simulate(graph, [{ type: 'remove_person', personId: 'p:c' }]);
    expect(busFactor(minor.shocked, 'd:1').busFactor).toBe(1);
    expect(minor.impacts.some((i) => i.nodeId === 'd:1')).toBe(false);
  });
});

describe('silent divergence', () => {
  const build = (opts: { modified?: number; reviewed?: number; start?: number; status?: 'todo' | 'in_progress'; viaIssue?: boolean }) => {
    const b = new GraphBuilder().person('p:a').epic('e:1', { ...(opts.start === undefined ? {} : { start: opts.start }), status: opts.status ?? 'in_progress', owner: 'p:a' });
    b.issue('i:1', { epic: 'e:1', assignee: 'p:a', effort: 1 });
    b.doc('d:1', {
      documents: [opts.viaIssue ? 'i:1' : 'e:1'],
      contributors: [['p:a', 1]],
      ...(opts.modified === undefined ? {} : { modified: day(opts.modified) }),
      ...(opts.reviewed === undefined ? {} : { reviewed: day(opts.reviewed) }),
    });
    return analyzeFragility(b.build());
  };

  it('flags a doc modified after the epic started and not reviewed since', () => {
    const report = build({ start: -15, modified: -3, reviewed: -12 });
    expect(report.metrics.divergentDocs).toBe(1);
    expect(report.divergences).toEqual([
      {
        docId: 'd:1',
        workId: 'e:1',
        epicId: 'e:1',
        modifiedAt: day(-3),
        reviewedAt: day(-12),
        startedAt: day(-15),
        reason: `"d:1" changed on ${day(-3)}, after "e:1" started on ${day(-15)}, and was last reviewed on ${day(-12)}.`,
      },
    ]);
  });

  it('flags a doc that was never reviewed', () => {
    const report = build({ start: -15, modified: -3 });
    expect(report.divergences[0]).toMatchObject({ reviewedAt: null });
    expect(report.divergences[0]!.reason).toContain('has never been reviewed by its owner');
  });

  it('follows a doc linked to an issue up to its epic', () => {
    const report = build({ start: -15, modified: -3, reviewed: -12, viaIssue: true });
    expect(report.divergences[0]).toMatchObject({ workId: 'i:1', epicId: 'e:1' });
  });

  it('does not flag a reviewed doc, an old change, or work that has not started', () => {
    expect(build({ start: -15, modified: -3, reviewed: -3 }).divergences).toEqual([]); // reviewed the same day
    expect(build({ start: -15, modified: -3, reviewed: -1 }).divergences).toEqual([]); // reviewed after the change
    expect(build({ start: -15, modified: -20 }).divergences).toEqual([]); // changed before the epic started
    expect(build({ start: 5, modified: -3 }).divergences).toEqual([]); // epic starts in the future
    expect(build({ modified: -3, status: 'todo' }).divergences).toEqual([]); // no start date and not started
    expect(build({ reviewed: -3 }).divergences).toEqual([]); // no modification date at all
  });

  it('treats an in-progress epic without a start date as started', () => {
    const report = build({ modified: -3, status: 'in_progress' });
    expect(report.divergences).toHaveLength(1);
    expect(report.divergences[0]).toMatchObject({ startedAt: null });
    expect(report.divergences[0]!.reason).toContain('was already under way');
  });

  it('costs alignment points in Ship Confidence', () => {
    const graph = (reviewed: number) =>
      new GraphBuilder()
        .person('p:a')
        .person('p:b')
        .goal('g', { target: 30 })
        .epic('e:1', { goal: 'g', start: -15, status: 'in_progress' })
        .issue('i:1', { epic: 'e:1', assignee: 'p:a', effort: 2 })
        .doc('d:1', { documents: ['e:1'], contributors: [['p:a', 1], ['p:b', 1]], modified: day(-3), reviewed: day(reviewed) })
        .build();
    const clean = analyzeFragility(graph(-1));
    const divergent = analyzeFragility(graph(-10));
    expect(clean.goals[0]!.confidence.components.alignment.value).toBe(1);
    expect(divergent.goals[0]!.confidence.components.alignment).toMatchObject({ value: 0, points: 0, detail: '1 of 1 doc changed without an owner review.' });
    expect(clean.metrics.shipConfidence - divergent.metrics.shipConfidence).toBe(10);
  });
});

describe('Ship Confidence (hand-computed)', () => {
  const parts = (report: FragilityReport | { goals: FragilityReport['goals'] }) => {
    const c = report.goals[0]!.confidence.components;
    return { schedule: c.schedule.value, flow: c.flow.value, resilience: c.resilience.value, docs: c.docs.value, alignment: c.alignment.value };
  };

  it('scores the baseline', () => {
    const report = analyzeFragility(handGraph());
    // schedule: 16 of 20 days = 0.8 => 1. flow: nothing stuck => 1.
    // resilience: e:1 (2) and d:1 (2) are fragile out of e:1 2 + e:2 2 + d:1 2 + d:2 3 = 9 => 5/9.
    expect(parts(report)).toEqual({ schedule: 1, flow: 1, resilience: 0.5556, docs: 1, alignment: 1 });
    // 100 * (0.40 + 0.25 + 0.15 * 5/9 + 0.10 + 0.10) = 93.33
    expect(report.goals[0]!.confidence.raw).toBeCloseTo(93.3333, 3);
    expect(report.goals[0]!.confidence.score).toBe(93);
    expect(report.metrics.shipConfidence).toBe(93);
    const c = report.goals[0]!.confidence.components;
    expect(c.schedule).toMatchObject({ weight: 0.4, points: 40, detail: 'Projected 4 business days ahead of the target.' });
    expect(c.flow.detail).toBe('0 of 4 open items blocked, orphaned or stalled.');
    expect(c.resilience.detail).toBe('2 of 4 epics and docs depend on a single person or on nobody.');
    const total = c.schedule.points + c.flow.points + c.resilience.points + c.docs.points + c.alignment.points;
    expect(total).toBeCloseTo(report.goals[0]!.confidence.raw, 1);
  });

  it('scores the org after losing p:a', () => {
    const result = simulate(handGraph(), [{ type: 'remove_person', personId: 'p:a' }]);
    // schedule: 28 / 20 = 1.4 => (1.5 - 1.4) / 0.7 = 0.1429. flow: all 4 open items stuck => 0.
    // resilience: only d:2 (3 of 9) is still safe => 3/9. docs: 1 of 2 orphaned => 0.5.
    expect(parts(result.shocked)).toEqual({ schedule: 0.1429, flow: 0, resilience: 0.3333, docs: 0.5, alignment: 1 });
    // 100 * (0.40 * 0.142857 + 0 + 0.15 / 3 + 0.05 + 0.10) = 25.71
    expect(result.shocked.goals[0]!.confidence.raw).toBeCloseTo(25.7143, 3);
    expect(result.shocked.metrics.shipConfidence).toBe(26);
    expect(result.shocked.goals[0]!.confidence.components.schedule.detail).toBe('Projected 8 business days past the target.');
  });

  it('follows the schedule curve: full marks with 20% buffer, zero at 50% over', () => {
    const scheduleAt = (effort: number): number => {
      const graph = new GraphBuilder().person('p:a').goal('g', { target: 20 }).epic('e:1', { goal: 'g' }).issue('i:1', { epic: 'e:1', assignee: 'p:a', effort }).build();
      return analyzeFragility(graph).goals[0]!.confidence.components.schedule.value;
    };
    expect(scheduleAt(10)).toBe(1);
    expect(scheduleAt(16)).toBe(1); // exactly 20% buffer
    expect(scheduleAt(20)).toBeCloseTo(0.7143, 4); // on the target date, no buffer
    expect(scheduleAt(25)).toBeCloseTo(0.3571, 4);
    expect(scheduleAt(30)).toBe(0); // 50% over
    expect(scheduleAt(60)).toBe(0);
  });

  it('gives a finished goal full schedule marks and a past-due goal none', () => {
    const done = new GraphBuilder().person('p:a').goal('g', { target: -5 }).epic('e:1', { goal: 'g' }).issue('i:1', { epic: 'e:1', assignee: 'p:a', effort: 3, status: 'done' }).build();
    expect(analyzeFragility(done).goals[0]!.confidence.components.schedule).toMatchObject({ value: 1, detail: 'No open work left.' });
    const late = new GraphBuilder().person('p:a').goal('g', { target: -5 }).epic('e:1', { goal: 'g' }).issue('i:1', { epic: 'e:1', assignee: 'p:a', effort: 3 }).build();
    const report = analyzeFragility(late);
    expect(report.goals[0]!.confidence.components.schedule.value).toBe(0);
    expect(report.goals[0]!.slipDays).toBe(8); // finishes day 3, target was day -5
  });

  it('weights the overall score by goal priority', () => {
    const graph = new GraphBuilder()
      .person('p:a')
      .person('p:b')
      .goal('g:critical', { target: 10, priority: 'critical' })
      .goal('g:low', { target: 40, priority: 'low' })
      .epic('e:1', { goal: 'g:critical' })
      .epic('e:2', { goal: 'g:low' })
      .issue('i:1', { epic: 'e:1', assignee: 'p:a', effort: 15 })
      .issue('i:2', { epic: 'e:2', assignee: 'p:b', effort: 5 })
      .build();
    const report = analyzeFragility(graph);
    const critical = report.goals.find((g) => g.goalId === 'g:critical')!.confidence.raw;
    const low = report.goals.find((g) => g.goalId === 'g:low')!.confidence.raw;
    // Each epic rests on one person: resilience 0. critical: schedule 0 => 45. low: schedule 1 => 85.
    expect(critical).toBe(45);
    expect(low).toBe(85);
    expect(report.metrics.shipConfidence).toBe(Math.round((4 * 45 + 1 * 85) / 5)); // 53, not the plain mean of 65
    expect(report.metrics.atRiskGoals).toBe(1);
    expect(report.metrics.projectedSlipDays).toBe(5);
  });

  it('accepts custom weights and normalises them', () => {
    const report = analyzeFragility(handGraph(), { params: { confidenceWeights: { schedule: 1, flow: 1, resilience: 0, docs: 0, alignment: 0 } } });
    expect(report.goals[0]!.confidence.components.schedule.weight).toBe(0.5);
    expect(report.metrics.shipConfidence).toBe(100); // resilience no longer counts
  });
});

describe('workloads', () => {
  it('derives load, headroom and utilisation from assigned effort over the planning horizon', () => {
    const report = analyzeFragility(handGraph());
    // p:a: 6 effort-days over a 20-day horizon = 1.5 days per week of a capacity of 5.
    expect(report.workloads.find((w) => w.personId === 'p:a')).toEqual({
      personId: 'p:a',
      available: true,
      capacityDaysPerWeek: 5,
      baseLoadDaysPerWeek: 0,
      assignedEffortDays: 6,
      loadDaysPerWeek: 1.5,
      headroomDaysPerWeek: 3.5,
      headroomEffortDays: 14,
      utilization: 0.3,
    });
    // p:c: 2.5 days of other work plus 3 effort-days (0.75 a week) = 3.25 of 5.
    expect(report.workloads.find((w) => w.personId === 'p:c')).toMatchObject({ loadDaysPerWeek: 3.25, headroomDaysPerWeek: 1.75, headroomEffortDays: 7, utilization: 0.65 });
  });

  it('shows a removed person with no capacity and an absent one with less', () => {
    const gone = simulate(handGraph(), [{ type: 'remove_person', personId: 'p:a' }]).shocked.workloads.find((w) => w.personId === 'p:a');
    expect(gone).toMatchObject({ available: false, capacityDaysPerWeek: 0, assignedEffortDays: 0, headroomEffortDays: 0, utilization: 0 });
    const away = simulate(handGraph(), [{ type: 'remove_person', personId: 'p:a', outOfOfficeDays: 10 }]).shocked.workloads.find((w) => w.personId === 'p:a');
    expect(away).toMatchObject({ available: true, capacityDaysPerWeek: 2.5, loadDaysPerWeek: 1.5, utilization: 0.6 });
  });
});
