import { describe, expect, it } from 'vitest';
import { buildDemoOrg, DEMO_IDS, DEMO_PRESETS } from '../../data/demo-org';
import { buildSyntheticOrg } from '../../data/synthetic-org';
import { applyPlan, CANDIDATE_WEIGHTS, evaluatePlan, FAMILIAR_THRESHOLD, proposeRebalance } from '../rebalance';
import { simulate } from '../simulate';
import type { OrgGraph, PlanAction, ReassignIssueAction, RescuePlan, Shock, SimulationResult, SplitTaskAction } from '../types';
import { GraphBuilder, handGraph } from './helpers';

const reassigns = (plan: RescuePlan): ReassignIssueAction[] =>
  plan.actions.filter((a): a is ReassignIssueAction => a.type === 'reassign_issue' && a.role === 'assignee');
const splits = (plan: RescuePlan): SplitTaskAction[] => plan.actions.filter((a): a is SplitTaskAction => a.type === 'split_task');
const byId = (plan: RescuePlan, id: string): PlanAction => {
  const action = plan.actions.find((a) => a.id === id);
  if (!action) throw new Error(`no action ${id} in ${plan.actions.map((a) => a.id).join(', ')}`);
  return action;
};

/** Everybody a plan gives work or ownership to. */
function recipients(plan: RescuePlan): string[] {
  const out: string[] = [];
  for (const action of plan.actions) {
    if (action.type === 'reassign_issue' || action.type === 'doc_handoff') out.push(action.toPersonId);
    if (action.type === 'create_handover_task') out.push(action.assigneeId);
    if (action.type === 'split_task') out.push(...action.parts.map((p) => p.personId));
  }
  return out;
}

function run(graph: OrgGraph, shocks: Shock[]): { result: SimulationResult; plan: RescuePlan } {
  const result = simulate(graph, shocks);
  return { result, plan: proposeRebalance(graph, result) };
}

describe('rescue plan on the hand graph', () => {
  const graph = handGraph();
  const { result, plan } = run(graph, [{ type: 'remove_person', personId: 'p:a' }]);

  it('gives the orphaned work to the teammate with context, not to whoever is free', () => {
    // Best-scoring pair first: i:4 (p:b co-wrote the doc of its epic) before i:1.
    expect(reassigns(plan).map((a) => [a.issueId, a.fromPersonId, a.toPersonId, a.reason])).toEqual([
      ['i:4', 'p:a', 'p:b', 'orphaned'],
      ['i:1', 'p:a', 'p:b', 'orphaned'],
    ]);
    const fourth = byId(plan, 'reassign:i:4') as ReassignIssueAction;
    // p:b: half of d:2 (0.30 x 0.5), same team (0.15), full headroom (0.25) => 55 points.
    expect(fourth.candidate.breakdown).toEqual({ docContribution: 0.5, epicExperience: 0, domainExperience: 0, sameTeam: 1, headroom: 1 });
    expect(fourth.candidate.score).toBe(55);
    expect(fourth.candidate.familiarity).toBe(0.4); // (0.15 + 0.15) / 0.75
    // rampUp = 1.1 + 0.4 x (1 - 0.4) = 1.34
    expect(fourth).toMatchObject({ rampUpFactor: 1.34, effortDaysBefore: 2, effortDaysAfter: 2.68, overloadsAssignee: false });
    expect(fourth.candidate.headroomEffortDays).toBe(14);
    // p:c also knows d:2 and e:2 but is on another team and scores 50: the alternative.
    expect(fourth.alternatives.map((c) => [c.personId, c.score])).toEqual([['p:c', 50]]);

    const first = byId(plan, 'reassign:i:1') as ReassignIssueAction;
    // p:b: same team (0.15), holds 3 of 9 points of e:1 (0.2 x 1/3), full headroom (0.25) => 46.7 points.
    expect(first.candidate.breakdown).toEqual({ docContribution: 0, epicExperience: 0.3333, domainExperience: 0, sameTeam: 1, headroom: 1 });
    expect(first.candidate.score).toBe(46.7);
    expect(first.candidate.familiarity).toBeCloseTo((0.2 / 3 + 0.15) / 0.75, 4);
    // rampUp = 1.1 + 0.4 x (1 - 0.2889) = 1.38
    expect(first).toMatchObject({ rampUpFactor: 1.38, effortDaysBefore: 4, effortDaysAfter: 5.52, overloadsAssignee: false });
    expect(first.candidate.fits).toBe(true);
    expect(first.candidate.headroomEffortDays).toBe(11.32); // 14 minus the 2.68 already booked for i:4
    expect(first.candidate.rationale).toBe('p:b already carries 33% of "e:1", is on the t:core team and has 11.3 days of headroom for the 5.5 days this needs.');
    // p:c has no shared team and no context on e:1.
    expect(first.alternatives.map((c) => c.personId)).toEqual(['p:c']);
    expect(first.alternatives[0]!.familiarity).toBeLessThan(FAMILIAR_THRESHOLD);
    expect(first.alternatives[0]!.rationale).toBe('p:c has no prior context on this work but has 7 days of headroom for the 6 days this needs.');
  });

  it('writes a structured comment and a handover task for each reassignment', () => {
    const first = byId(plan, 'reassign:i:1') as ReassignIssueAction;
    expect(first.comment.split('\n')).toEqual([
      'BlastRadius rebalance: reassigned from p:a to p:b because p:a is no longer available.',
      'Why p:b: p:b already carries 33% of "e:1", is on the t:core team and has 11.3 days of headroom for the 5.5 days this needs.',
      'Ramp-up: x1.38 (remaining effort 4d -> 5.5d).',
      'Scenario: p:a leaves.',
    ]);
    const handover = byId(plan, 'handover:i:1');
    expect(handover).toMatchObject({
      type: 'create_handover_task',
      dependsOn: ['reassign:i:1'],
      title: 'Handover: i:1 (p:a to p:b)',
      linkedIssueId: 'i:1',
      assigneeId: 'p:b',
      estimateDays: 1.5, // (1.38 - 1) x 4 days
      labels: ['blastradius-handover'],
    });
    const description = (handover as { description: string }).description;
    expect(description).toContain('p:a is not available for a handover');
    expect(description).toContain('Read "d:1"; nobody else is left who knows it, so record what you learn.');
    const other = byId(plan, 'handover:i:4') as { description: string; estimateDays: number };
    expect(other.estimateDays).toBe(0.7); // (1.34 - 1) x 2 days
    expect(other.description).toContain('Read "d:2"; ask p:c.');
  });

  it('hands over the ownerless epic and the orphaned doc', () => {
    expect(byId(plan, 'reassign:e:1')).toMatchObject({ role: 'owner', reason: 'owner_lost', fromPersonId: 'p:a', toPersonId: 'p:b', effortDaysAfter: 0 });
    expect(byId(plan, 'doc:d:1')).toMatchObject({ type: 'doc_handoff', docId: 'd:1', fromPersonId: null, toPersonId: 'p:b' });
    expect(plan.actions.map((a) => a.id)).toEqual(['reassign:i:4', 'handover:i:4', 'reassign:i:1', 'handover:i:1', 'reassign:e:1', 'doc:d:1']);
    expect(plan.unresolved).toEqual([]);
  });

  it('reports healed numbers that come from re-running the engine on the healed graph', () => {
    // p:b's queue by due date: i:1 (5.52d), i:2 (6d), i:4 (2.68d). i:2 ends 11.52, i:3 at half speed 17.52 => day 18.
    expect(plan.healed.schedule['i:1']!.finishDay).toBe(6);
    expect(plan.healed.schedule['i:2']!.finishDay).toBe(12);
    expect(plan.healed.schedule['i:4']!.finishDay).toBe(15);
    expect(plan.healed.schedule['g']!.finishDay).toBe(18);
    expect(plan.metrics.healed).toMatchObject({ orphanedItems: 0, blockedItems: 0, orphanedDocs: 0, projectedSlipDays: 0, atRiskGoals: 0 });
    expect(plan.recovery.projectedSlipDays).toEqual({ baseline: 0, shocked: 8, healed: 0 });
    expect(plan.recovery.shipConfidence).toEqual({ baseline: 93, shocked: 26, healed: plan.metrics.healed.shipConfidence });
    expect(plan.metrics.healed.shipConfidence).toBeGreaterThan(70);
    expect(plan.metrics.healed.shipConfidence).toBeLessThan(93); // most of the damage, not all of it
    expect(plan.recovery.confidenceRecovered).toBeCloseTo((plan.metrics.healed.shipConfidence - 26) / (93 - 26), 4);
    // Independent check: apply the plan by hand and simulate again against the original commitments.
    const healedGraph = applyPlan(graph, plan).graph;
    const again = simulate(healedGraph, result.shocks, { commitments: result.commitments });
    expect(again.shocked.metrics).toEqual(plan.metrics.healed);
    expect(again.shocked.schedule).toEqual(plan.healed.schedule);
    expect(plan.metrics.baseline).toEqual(result.baseline.metrics);
    expect(plan.metrics.shocked).toEqual(result.shocked.metrics);
  });

  it('counts single points of failure on the healed graph', () => {
    // e:1 and d:1 now rest on p:b alone; e:2 is shared by p:b and p:c. Two, as before the shock (three while shocked).
    expect(plan.healed.busFactors.map((b) => [b.nodeId, b.busFactor])).toEqual([['d:1', 1], ['d:2', 2], ['e:1', 1], ['e:2', 2], ['g', 1]]);
    expect(plan.metrics.healed.spofCount).toBe(2);
    expect(plan.metrics.shocked.spofCount).toBe(3);
    expect(plan.notes).toEqual([]);
  });
});

describe('applying a plan', () => {
  const graph = handGraph();
  const { result, plan } = run(graph, [{ type: 'remove_person', personId: 'p:a' }]);

  it('applies everything by default, on a copy', () => {
    const applied = applyPlan(graph, plan);
    expect(applied.applied).toEqual(plan.actions.map((a) => a.id));
    expect(applied.skipped).toEqual([]);
    const assignee = (id: string): string | null | undefined => applied.graph.edges.find((e) => e.type === 'assigned_to' && e.from === id)?.to;
    expect(assignee('i:1')).toBe('p:b');
    expect(assignee('i:4')).toBe('p:b');
    expect(applied.graph.nodes.find((n) => n.id === 'i:1')).toMatchObject({ remainingEffortDays: 5.52 });
    expect(applied.graph.edges.filter((e) => e.type === 'assigned_to' && e.from === 'i:1')).toHaveLength(1);
    expect(applied.graph.edges.find((e) => e.type === 'owned_by' && e.from === 'e:1')?.to).toBe('p:b');
    expect(applied.graph.edges.find((e) => e.type === 'owned_by' && e.from === 'd:1')?.to).toBe('p:b');
    // The input still says p:a.
    expect(graph.edges.find((e) => e.type === 'assigned_to' && e.from === 'i:1')?.to).toBe('p:a');
    expect(graph.nodes.find((n) => n.id === 'i:1')).toMatchObject({ remainingEffortDays: 4 });
    expect(applied.graph.nodes).toHaveLength(graph.nodes.length); // a handover task is a write-back artefact, not a node
  });

  it('applies only the actions a human selected', () => {
    const applied = applyPlan(graph, plan, ['reassign:i:1']);
    expect(applied.applied).toEqual(['reassign:i:1']);
    expect(applied.graph.edges.find((e) => e.type === 'assigned_to' && e.from === 'i:1')?.to).toBe('p:b');
    expect(applied.graph.edges.find((e) => e.type === 'assigned_to' && e.from === 'i:4')?.to).toBe('p:a');
    expect(applyPlan(graph, plan, []).applied).toEqual([]);
    expect(JSON.stringify(applyPlan(graph, plan, []).graph)).toBe(JSON.stringify(graph));
  });

  it('skips an action whose prerequisite was not selected, and unknown ids', () => {
    const applied = applyPlan(graph, plan, ['handover:i:1', 'reassign:i:4', 'made-up']);
    expect(applied.applied).toEqual(['reassign:i:4']);
    expect(applied.skipped).toEqual([
      { actionId: 'made-up', reason: 'Unknown action id.' },
      { actionId: 'handover:i:1', reason: 'Requires "reassign:i:1", which was not applied.' },
    ]);
  });

  it('skips actions that no longer fit the graph instead of throwing', () => {
    const without = { ...graph, nodes: graph.nodes.filter((n) => n.id !== 'i:1' && n.id !== 'p:b') };
    const applied = applyPlan(without, plan);
    expect(applied.applied).toEqual([]);
    expect(applied.skipped.map((s) => s.actionId)).toEqual(plan.actions.map((a) => a.id));
    const reason = (id: string): string => applied.skipped.find((s) => s.actionId === id)!.reason;
    expect(reason('reassign:i:1')).toBe('The work item no longer exists.');
    expect(reason('reassign:i:4')).toBe('The proposed owner is not an active person in the graph.');
    expect(reason('handover:i:4')).toBe('Requires "reassign:i:4", which was not applied.');
    expect(reason('doc:d:1')).toBe('The proposed owner is not an active person in the graph.');
    expect(applyPlan(graph, null).applied).toEqual([]);
  });

  it('scores a partial approval between shocked and fully healed', () => {
    const all = evaluatePlan(graph, result, plan);
    expect(all.healed.metrics).toEqual(plan.metrics.healed);
    expect(all.bar.find((r) => r.key === 'shipConfidence')).toMatchObject({ baseline: 93, shocked: 26, healed: plan.metrics.healed.shipConfidence });
    const none = evaluatePlan(graph, result, plan, []);
    expect(none.healed.metrics).toEqual(result.shocked.metrics);
    const half = evaluatePlan(graph, result, plan, ['reassign:i:1', 'handover:i:1']);
    expect(half.applied).toEqual(['reassign:i:1', 'handover:i:1']);
    expect(half.healed.metrics.orphanedItems).toBe(1); // i:4 is still orphaned
    expect(half.healed.metrics.shipConfidence).toBeGreaterThan(none.healed.metrics.shipConfidence);
    expect(half.healed.metrics.shipConfidence).toBeLessThan(all.healed.metrics.shipConfidence);
    // Selecting the handover task without changing anything else changes no number: its effort is in the ramp-up.
    expect(evaluatePlan(graph, result, plan, ['reassign:i:1']).healed.metrics).toEqual(half.healed.metrics);
  });
});

describe('ranking backups from graph signals', () => {
  // Two orphaned items in one epic. p:b co-wrote the spec, p:c is a teammate, p:d is on another team with the most free time.
  const build = (withPastWork = false): OrgGraph => {
    const b = new GraphBuilder()
      .team('t:x')
      .team('t:y')
      .person('p:a', { team: 't:x' })
      .person('p:b', { team: 't:x', baseLoad: 1 })
      .person('p:c', { team: 't:x', baseLoad: 1 })
      .person('p:d', { team: 't:y' })
      .goal('g', { target: 30 })
      .epic('e:1', { goal: 'g', team: 't:x', projectKey: 'X' })
      .issue('i:1', { epic: 'e:1', assignee: 'p:a', effort: 2, projectKey: 'X', component: 'Billing' })
      .issue('i:2', { epic: 'e:1', assignee: 'p:a', effort: 2, projectKey: 'X', component: 'Billing' })
      .doc('d:spec', { documents: ['e:1'], contributors: [['p:a', 8], ['p:b', 2]] });
    if (withPastWork) b.issue('i:old', { assignee: 'p:c', effort: 1, status: 'done', projectKey: 'X', component: 'Billing' });
    return b.build();
  };

  it('prefers the co-author over a teammate, and a teammate over a stranger with more time', () => {
    const { plan } = run(build(), [{ type: 'remove_person', personId: 'p:a' }]);
    const first = byId(plan, 'reassign:i:1') as ReassignIssueAction;
    expect(first.toPersonId).toBe('p:b');
    // 0.30 x 0.2 (wrote 20% of the spec) + 0.15 (team) + 0.25 (headroom) => 46 points.
    expect(first.candidate.breakdown).toEqual({ docContribution: 0.2, epicExperience: 0, domainExperience: 0, sameTeam: 1, headroom: 1 });
    expect(first.candidate.score).toBe(46);
    expect(first.rampUpFactor).toBe(1.39); // familiarity 0.28
    expect(first.candidate.rationale).toBe(
      'p:b is the only remaining contributor to "d:spec" (20% of its content), is on the t:x team and has 16 days of headroom for the 2.8 days this needs.',
    );
    expect(first.alternatives.map((c) => [c.personId, c.score])).toEqual([['p:c', 40], ['p:d', 25]]);
    // p:d has the most headroom and nothing else.
    expect(first.alternatives[1]!.breakdown).toEqual({ docContribution: 0, epicExperience: 0, domainExperience: 0, sameTeam: 0, headroom: 1 });
    expect(first.alternatives[1]!.headroomEffortDays).toBe(20);
  });

  it('is not round-robin: both items go to the best person while they have room', () => {
    const { plan } = run(build(), [{ type: 'remove_person', personId: 'p:a' }]);
    expect(reassigns(plan).map((a) => a.toPersonId)).toEqual(['p:b', 'p:b']);
    // The second assignment saw the headroom left after the first.
    expect(reassigns(plan)[1]!.candidate.headroomEffortDays).toBeCloseTo(16 - 2 * 1.39, 2);
  });

  it('moves on to the next person once the best one is full', () => {
    const graph = build();
    const busy = { ...graph, nodes: graph.nodes.map((n) => (n.id === 'p:b' ? { ...n, baseLoadDaysPerWeek: 4.2 } : n)) };
    // p:b now has 0.8 days a week free: 3.2 effort-days, enough for one item (2.78) but not two.
    const { plan } = run(busy, [{ type: 'remove_person', personId: 'p:a' }]);
    expect(reassigns(plan).map((a) => a.toPersonId).sort()).toEqual(['p:b', 'p:c']);
    expect(plan.healed.workloads.every((w) => w.utilization <= 1.0001)).toBe(true);
  });

  it('counts past work in the same project and component', () => {
    const { plan } = run(build(true), [{ type: 'remove_person', personId: 'p:a' }]);
    const all = reassigns(plan).flatMap((a) => [a.candidate, ...a.alternatives]);
    const pc = all.find((c) => c.personId === 'p:c')!;
    expect(pc.breakdown).toMatchObject({ docContribution: 0, domainExperience: 1, sameTeam: 1 });
    expect(pc.rationale).toContain('has worked in the same project and component');
  });

  it('lets the simulation break a near-tie, spreading two items over two close candidates', () => {
    // With past work, p:c scores 50 and p:b 46: within 5 points. Two people in parallel finish sooner
    // and leave no single point of failure, so the simulation splits the pair between them.
    const { plan } = run(build(true), [{ type: 'remove_person', personId: 'p:a' }]);
    expect(reassigns(plan).map((a) => a.toPersonId).sort()).toEqual(['p:b', 'p:c']);
    const piled = run(build(), [{ type: 'remove_person', personId: 'p:a' }]).plan;
    expect(plan.healed.schedule['g']!.finishDay).toBeLessThan(piled.healed.schedule['g']!.finishDay);
  });

  it('uses weights that sum to one', () => {
    const total = Object.values(CANDIDATE_WEIGHTS).reduce((s, w) => s + w, 0);
    expect(total).toBeCloseTo(1, 10);
    expect(CANDIDATE_WEIGHTS.headroom).toBe(0.25);
  });
});

describe('capacity rules', () => {
  const lone = (teammates: Array<{ id: string; baseLoad: number; team?: string }>, effort: number): OrgGraph => {
    const b = new GraphBuilder().team('t:x').team('t:y').person('p:a', { team: 't:x' });
    for (const mate of teammates) b.person(mate.id, { team: mate.team ?? 't:x', baseLoad: mate.baseLoad });
    return b.goal('g', { target: 40 }).epic('e:1', { goal: 'g', team: 't:x' }).issue('i:1', { epic: 'e:1', assignee: 'p:a', effort }).build();
  };

  it('splits an item between two familiar people when neither can take all of it', () => {
    // Each has 1.5 days a week free = 6 effort-days; the item needs 8 x 1.42 = 11.4.
    const { plan } = run(lone([{ id: 'p:b', baseLoad: 3.5 }, { id: 'p:c', baseLoad: 3.5 }], 8), [{ type: 'remove_person', personId: 'p:a' }]);
    expect(reassigns(plan)).toEqual([]);
    const split = splits(plan)[0]!;
    expect(split).toMatchObject({ id: 'split:i:1', issueId: 'i:1', fromPersonId: 'p:a', reason: 'orphaned' });
    expect(split.parts.map((p) => [p.personId, p.effortDays, p.rampUpFactor, p.nodeId])).toEqual([
      ['p:b', 4, 1.42, 'i:1'],
      ['p:c', 4, 1.42, 'i:1~part2'],
    ]);
    expect(split.summary).toBe('Split "i:1" between p:b (4d) and p:c (4d).');
    expect(plan.actions.map((a) => a.id)).toEqual(['split:i:1', 'handover:i:1:p:b', 'handover:i:1:p:c']);
    const healed = applyPlan(lone([{ id: 'p:b', baseLoad: 3.5 }, { id: 'p:c', baseLoad: 3.5 }], 8), plan).graph;
    const part = healed.nodes.find((n) => n.id === 'i:1~part2')!;
    expect(part).toMatchObject({ kind: 'issue', derivedFrom: 'i:1', remainingEffortDays: 5.68, label: 'i:1 (part 2 of 2)' });
    expect(healed.edges.some((e) => e.type === 'child_of' && e.from === 'i:1~part2' && e.to === 'e:1')).toBe(true);
    expect(plan.metrics.healed.orphanedItems).toBe(0);
    for (const w of plan.healed.workloads) expect(w.utilization).toBeLessThanOrEqual(1.0001);
    // Two halves in parallel at 0.3 days per day each: 5.68 / 0.3 = 19 days, against 8 x 1.5 + 10 = 22 unowned.
    expect(plan.healed.schedule['g']!.finishDay).toBe(19);
    expect(plan.metrics.healed.orphanedItems + plan.metrics.healed.blockedItems).toBe(0);
  });

  it('keeps the blockers and dependents of a split item on both parts', () => {
    const graph = new GraphBuilder()
      .team('t:x')
      .person('p:a', { team: 't:x' })
      .person('p:b', { team: 't:x', baseLoad: 3.5 })
      .person('p:c', { team: 't:x', baseLoad: 3.5 })
      .person('p:z')
      .issue('i:0', { assignee: 'p:z', effort: 3 })
      .issue('i:1', { assignee: 'p:a', effort: 8, blockedBy: ['i:0'] })
      .issue('i:2', { assignee: 'p:z', effort: 1, blockedBy: ['i:1'] })
      .build();
    const { plan } = run(graph, [{ type: 'remove_person', personId: 'p:a' }]);
    const healed = applyPlan(graph, plan).graph;
    const blocks = healed.edges.filter((e) => e.type === 'blocks').map((e) => `${e.from}>${e.to}`).sort();
    expect(blocks).toEqual(['i:0>i:1', 'i:0>i:1~part2', 'i:1>i:2', 'i:1~part2>i:2']);
    expect(plan.healed.schedule['i:1~part2']!.startDay).toBe(3);
    expect(plan.healed.schedule['i:2']!.startDay).toBe(22); // after both halves: 3 + 5.68 / 0.3
  });

  it('falls back to somebody without context only when nobody familiar has room, and says so', () => {
    const { plan } = run(lone([{ id: 'p:b', baseLoad: 4.9 }, { id: 'p:d', baseLoad: 0, team: 't:y' }], 4), [{ type: 'remove_person', personId: 'p:a' }]);
    const action = reassigns(plan)[0]!;
    expect(action).toMatchObject({ toPersonId: 'p:d', rampUpFactor: 1.5, effortDaysAfter: 6, overloadsAssignee: false });
    expect(action.candidate.familiarity).toBe(0);
    expect(action.alternatives[0]).toMatchObject({ personId: 'p:b', fits: false });
    expect(plan.notes).toContain('p:d takes "i:1" without prior context (ramp-up x1.5): nobody familiar with it had the headroom.');
  });

  it('overloads somebody only when nothing else is possible, flags it and says so', () => {
    // p:b is fast but fully booked: 19 effort-days in a 20-day horizon leaves 1 day of headroom.
    const graph = new GraphBuilder()
      .team('t:x')
      .person('p:a', { team: 't:x' })
      .person('p:b', { team: 't:x' })
      .goal('g', { target: 60 })
      .epic('e:1', { goal: 'g', team: 't:x' })
      .issue('i:1', { epic: 'e:1', assignee: 'p:a', effort: 4, due: 5 })
      .issue('i:big', { epic: 'e:1', assignee: 'p:b', effort: 19, due: 30 })
      .build();
    const { result, plan } = run(graph, [{ type: 'remove_person', personId: 'p:a' }]);
    const action = reassigns(plan)[0]!;
    expect(action).toMatchObject({ issueId: 'i:1', toPersonId: 'p:b', overloadsAssignee: true });
    expect(action.candidate).toMatchObject({ fits: false, headroomEffortDays: 1 });
    expect(action.comment).toContain('Warning: nobody had enough headroom; this pushes p:b past capacity.');
    // p:b holds half of e:1 and is on the team: familiarity 1/3, ramp-up 1.37. 4 x 1.37 = 5.48 needed, 1 available.
    expect(action.rampUpFactor).toBe(1.37);
    expect(plan.notes).toEqual([
      'Nobody has enough headroom for "i:1"; it goes to p:b anyway, 4.5 effort-days over their capacity for the next 20 business days.',
      'p:b ends up at 122% of capacity over the next 20 business days.', // (19 + 5.48) / 20
      '1 epic or doc still depends on a single person after the plan (0 before the shock); pair a second person on it when capacity allows.',
    ]);
    expect(plan.healed.workloads.find((w) => w.personId === 'p:b')!.utilization).toBe(1.224); // (19 + 5.48) / 20
    expect(plan.metrics.healed.orphanedItems).toBe(0);
    // Still the right call: p:b finishes it on day 6, a backfill would on day 16.
    expect(result.shocked.schedule['i:1']!.finishDay).toBe(16);
    expect(plan.healed.schedule['i:1']!.finishDay).toBe(6);
  });

  it('does not force work onto somebody who would be slower than waiting for a backfill', () => {
    // The only other person has half a day a week: 10 days of work would take them 142 business days.
    const { plan } = run(lone([{ id: 'p:b', baseLoad: 4.5 }], 10), [{ type: 'remove_person', personId: 'p:a' }]);
    expect(plan.actions).toEqual([]);
    expect(plan.unresolved).toEqual([
      {
        nodeId: 'i:1',
        reason:
          'Left without an owner: giving it to p:b, the best candidate with room, would finish later than the 10-business-day backfill the model assumes. It needs a new owner from outside the current plan.',
      },
    ]);
    expect(plan.metrics.healed).toEqual(plan.metrics.shocked);
  });

  it('leaves the item unresolved when nobody at all is available', () => {
    const { plan } = run(lone([], 4), [{ type: 'remove_person', personId: 'p:a' }]);
    expect(plan.actions).toEqual([]);
    expect(plan.unresolved).toEqual([{ nodeId: 'i:1', reason: 'Nobody is available to take this item.' }]);
    expect(plan.metrics.healed).toEqual(plan.metrics.shocked);
    expect(plan.recovery.confidenceRecovered).toBe(0);
  });

  it('never assigns to somebody removed, inactive or out of office', () => {
    const graph = new GraphBuilder()
      .team('t:x')
      .person('p:a', { team: 't:x' })
      .person('p:gone', { team: 't:x' })
      .person('p:away', { team: 't:x' })
      .person('p:inactive', { team: 't:x', active: false })
      .person('p:ok')
      .epic('e:1', { team: 't:x', owner: 'p:gone' })
      .issue('i:1', { epic: 'e:1', assignee: 'p:a', effort: 3 })
      .issue('i:2', { epic: 'e:1', assignee: 'p:gone', effort: 3 })
      .doc('d:1', { documents: ['e:1'], contributors: [['p:gone', 5]] })
      .build();
    const { plan } = run(graph, [
      { type: 'remove_person', personId: 'p:a' },
      { type: 'remove_person', personId: 'p:gone' },
      { type: 'remove_person', personId: 'p:away', outOfOfficeDays: 3 },
    ]);
    expect(new Set(recipients(plan))).toEqual(new Set(['p:ok']));
    expect(plan.actions.map((a) => a.id)).toEqual(['reassign:i:1', 'handover:i:1', 'reassign:i:2', 'handover:i:2', 'reassign:e:1', 'doc:d:1']);
    for (const action of reassigns(plan)) {
      for (const alt of action.alternatives) expect(['p:a', 'p:gone', 'p:away', 'p:inactive']).not.toContain(alt.personId);
    }
  });

  it('respects capacity on random orgs: nobody is pushed past 100% unless the action is flagged', () => {
    for (let seed = 1; seed <= 10; seed++) {
      const graph = buildSyntheticOrg({ nodes: 90 + seed * 15, seed, sparsity: 0.08 });
      const people = graph.nodes.filter((n) => n.kind === 'person').map((n) => n.id);
      const shocks: Shock[] = [
        { type: 'remove_person', personId: people[seed % people.length]! },
        { type: 'remove_person', personId: people[(seed * 3 + 1) % people.length]!, outOfOfficeDays: 8 },
      ];
      const { result, plan } = run(graph, shocks);
      const removed = new Set(shocks.map((s) => (s.type === 'remove_person' ? s.personId : '')));
      for (const person of recipients(plan)) expect(removed.has(person)).toBe(false);
      const flagged = new Set(reassigns(plan).filter((a) => a.overloadsAssignee).map((a) => a.toPersonId));
      const gotWork = new Set([...reassigns(plan).map((a) => a.toPersonId), ...splits(plan).flatMap((s) => s.parts.map((p) => p.personId))]);
      for (const personId of gotWork) {
        if (flagged.has(personId)) continue;
        const before = result.shocked.workloads.find((w) => w.personId === personId)!;
        const after = plan.healed.workloads.find((w) => w.personId === personId)!;
        expect(after.utilization, `seed ${seed}: ${personId}`).toBeLessThanOrEqual(Math.max(1.0001, before.utilization + 1e-9));
      }
      // Every forced overload is spelled out in the notes.
      for (const action of reassigns(plan).filter((a) => a.overloadsAssignee)) {
        expect(plan.notes.some((n) => n.startsWith('Nobody has enough headroom') && n.includes(`"${graph.nodes.find((x) => x.id === action.issueId)!.label}"`))).toBe(true);
      }
      // Do no harm: neither headline number ends up worse than doing nothing.
      expect(plan.metrics.healed.orphanedItems).toBeLessThanOrEqual(plan.metrics.shocked.orphanedItems);
      expect(plan.metrics.healed.shipConfidence, `seed ${seed}`).toBeGreaterThanOrEqual(plan.metrics.shocked.shipConfidence);
      expect(plan.metrics.healed.projectedSlipDays, `seed ${seed}`).toBeLessThanOrEqual(plan.metrics.shocked.projectedSlipDays);
      // What the plan could not place is listed with a reason, never silently dropped.
      const stillOrphaned = plan.healed.orphanedItemIds.map((id) => graph.nodes.find((n) => n.id === id)?.derivedFrom ?? id);
      for (const id of stillOrphaned) expect(plan.unresolved.some((u) => u.nodeId === id && u.reason.length > 20), `seed ${seed}: ${id}`).toBe(true);
      expect(evaluatePlan(graph, result, plan).healed.metrics).toEqual(plan.metrics.healed);
    }
  });
});

describe('rescue without orphans', () => {
  it('reassigns the work of somebody who is away for long, but not for a short absence', () => {
    const graph = new GraphBuilder()
      .team('t:x')
      .person('p:a', { team: 't:x' })
      .person('p:b', { team: 't:x' })
      .goal('g', { target: 12 })
      .epic('e:1', { goal: 'g', team: 't:x' })
      .issue('i:1', { epic: 'e:1', assignee: 'p:a', effort: 8 })
      .build();
    const long = run(graph, [{ type: 'remove_person', personId: 'p:a', outOfOfficeDays: 15 }]);
    expect(long.result.shocked.metrics.projectedSlipDays).toBe(11); // 15 + 8 = 23 against 12
    expect(reassigns(long.plan).map((a) => [a.issueId, a.toPersonId, a.reason])).toEqual([['i:1', 'p:b', 'stalled']]);
    expect(long.plan.metrics.healed.projectedSlipDays).toBe(0); // 8 x 1.42 = 11.4 => day 12
    const handover = long.plan.actions.find((a) => a.type === 'create_handover_task') as { description: string };
    expect(handover.description).toContain('p:a is taking over'.replace('p:a', 'p:b'));
    const short = run(graph, [{ type: 'remove_person', personId: 'p:a', outOfOfficeDays: 2 }]);
    expect(short.result.shocked.metrics.projectedSlipDays).toBe(0); // 2 + 8 = 10, still inside 12
    expect(short.plan.actions).toEqual([]);
  });

  it('brings in a helper on the critical path after a slip, and leaves a healthy org alone', () => {
    const graph = new GraphBuilder()
      .team('t:x')
      .person('p:a', { team: 't:x' })
      .person('p:b', { team: 't:x' })
      .goal('g', { target: 13 })
      .epic('e:1', { goal: 'g', team: 't:x' })
      .issue('i:1', { epic: 'e:1', assignee: 'p:a', effort: 1 })
      .issue('i:2', { epic: 'e:1', assignee: 'p:a', effort: 10, blockedBy: ['i:1'] })
      .build();
    const calm = run(graph, []);
    expect(calm.plan.actions).toEqual([]);
    expect(calm.plan.metrics.healed).toEqual(calm.plan.metrics.baseline);
    const { result, plan } = run(graph, [{ type: 'slip', nodeId: 'i:1', businessDays: 5 }]);
    expect(result.shocked.metrics.projectedSlipDays).toBe(3); // 1 + 5 + 10 = 16 against 13
    expect(splits(plan).map((s) => [s.issueId, s.reason, s.parts.map((p) => p.personId)])).toEqual([['i:2', 'critical_path', ['p:a', 'p:b']]]);
    expect(splits(plan)[0]!.parts[0]).toMatchObject({ effortDays: 5, rampUpFactor: 1, candidate: null }); // the owner keeps half, no ramp-up
    expect(splits(plan)[0]!.parts[1]).toMatchObject({ effortDays: 5, rampUpFactor: 1.42, nodeId: 'i:2~part2' });
    // p:a's half ends on day 11; p:b's half takes 5 x 1.42 = 7.1 days from day 6: 13.1 => day 14.
    expect(plan.healed.schedule['i:2']!.finishDay).toBe(11);
    expect(plan.healed.schedule['i:2~part2']!.finishDay).toBe(14);
    expect(plan.metrics.healed.projectedSlipDays).toBe(1);
    expect(plan.notes).toContain('The plan does not recover everything: the worst deliverable is still projected 1 business day late (was 3).');
    expect(plan.metrics.healed.blockedItems).toBe(1); // both halves of i:2 wait on the slipped i:1, counted once
    const off = proposeRebalance(graph, result, { crashCriticalPath: false });
    expect(off.actions).toEqual([]);
  });

  it('carries a slip onto both parts of a split item', () => {
    const graph = new GraphBuilder()
      .team('t:x')
      .person('p:a', { team: 't:x' })
      .person('p:b', { team: 't:x' })
      .goal('g', { target: 8 })
      .epic('e:1', { goal: 'g', team: 't:x' })
      .issue('i:1', { epic: 'e:1', assignee: 'p:a', effort: 8 })
      .build();
    const { plan } = run(graph, [{ type: 'slip', nodeId: 'i:1', businessDays: 4 }]);
    expect(splits(plan).map((s) => s.issueId)).toEqual(['i:1']);
    // Each half is still 4 days late: 4 + 4 = 8 for p:a, 4 x 1.42 + 4 = 9.68 for p:b.
    expect(plan.healed.schedule['i:1']!.finishDay).toBe(8);
    expect(plan.healed.schedule['i:1~part2']!.finishDay).toBe(10);
    expect(plan.recovery.projectedSlipDays).toEqual({ baseline: 0, shocked: 4, healed: 2 });
  });

  it('stays within its evaluation budget', () => {
    const graph = buildDemoOrg('2026-12-09');
    const result = simulate(graph, DEMO_PRESETS[1]!.shocks);
    const full = proposeRebalance(graph, result);
    const tight = proposeRebalance(graph, result, { maxEvaluations: 5 });
    expect(tight.evaluations).toBeLessThanOrEqual(5 + 1);
    expect(tight.evaluations).toBeLessThan(full.evaluations);
    expect(tight.metrics.healed.shipConfidence).toBeGreaterThanOrEqual(tight.metrics.shocked.shipConfidence);
  });
});

describe('Monte Carlo on the healed org', () => {
  it('reports the healed distribution with the same seed and runs', () => {
    const graph = buildDemoOrg('2026-12-09');
    const result = simulate(graph, DEMO_PRESETS[0]!.shocks, { monteCarlo: { runs: 300, seed: 7 } });
    const plan = proposeRebalance(graph, result);
    const healed = plan.healedMonteCarlo!;
    expect(healed).toMatchObject({ runs: 300, seed: 7 });
    expect(healed.goals.map((g) => g.goalId)).toEqual(result.monteCarlo!.goals.map((g) => g.goalId));
    const launch = healed.goals.find((g) => g.goalId === DEMO_IDS.goals.launch)!.healed;
    const shocked = result.monteCarlo!.goals.find((g) => g.goalId === DEMO_IDS.goals.launch)!.shocked;
    expect(launch.p50).toBeLessThan(shocked.p50);
    expect(launch.p95).toBeLessThan(shocked.p95);
    expect(launch.missProbability).toBeLessThan(shocked.missProbability);
    expect(proposeRebalance(graph, result).healedMonteCarlo).toEqual(healed);
    expect(proposeRebalance(graph, simulate(graph, DEMO_PRESETS[0]!.shocks)).healedMonteCarlo).toBeNull();
  });
});
