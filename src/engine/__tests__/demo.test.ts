import { describe, expect, it } from 'vitest';
import {
  buildDemoOrg,
  DEMO_COMPANY,
  DEMO_IDS,
  DEMO_LABEL,
  DEMO_PRESETS,
  demoSeedBlueprint,
  graphFromBlueprint,
} from '../../data/demo-org';
import { addBusinessDaysIso } from '../dates';
import { analyzeFragility } from '../fragility';
import { buildIndex } from '../graph';
import { proposeRebalance } from '../rebalance';
import { simulate } from '../simulate';
import type { Metrics, ReassignIssueAction, SimulationResult, SplitTaskAction } from '../types';

const REF = '2026-12-09';
const { people: P, teams: T, goals: G, epics: E, issues: I, docs: D } = DEMO_IDS;
const graph = buildDemoOrg(REF);
const preset = (id: string) => DEMO_PRESETS.find((p) => p.id === id)!;
const wave = (result: SimulationResult, n: number): string[] => [...(result.waves.find((w) => w.wave === n)?.nodeIds ?? [])].sort();
const impactOf = (result: SimulationResult, id: string) => result.impacts.find((i) => i.nodeId === id)!;

const BASELINE: Metrics = {
  shipConfidence: 94,
  blockedItems: 0,
  orphanedItems: 0,
  orphanedDocs: 0,
  projectedSlipDays: 0,
  spofCount: 4,
  atRiskGoals: 0,
  divergentDocs: 1,
};

describe('demo org: shape', () => {
  it('is a connected org of the advertised size', () => {
    const count = (kind: string): number => graph.nodes.filter((n) => n.kind === kind).length;
    expect({ person: count('person'), team: count('team'), goal: count('goal'), epic: count('epic'), issue: count('issue'), doc: count('doc') }).toEqual({
      person: 11,
      team: 4,
      goal: 3,
      epic: 6,
      issue: 15,
      doc: 7,
    });
    expect(graph.nodes).toHaveLength(46);
    expect(graph.edges).toHaveLength(130);
    expect(graph.name).toBe('Quillpond: Q1 Product & Marketing Launch');
    // One connected component.
    const neighbours = new Map<string, string[]>();
    for (const e of graph.edges) {
      neighbours.set(e.from, [...(neighbours.get(e.from) ?? []), e.to as string]);
      neighbours.set(e.to as string, [...(neighbours.get(e.to as string) ?? []), e.from]);
    }
    const seen = new Set<string>([graph.nodes[0]!.id]);
    const queue = [graph.nodes[0]!.id];
    while (queue.length > 0) for (const next of neighbours.get(queue.pop()!) ?? []) if (!seen.has(next)) (seen.add(next), queue.push(next));
    expect(seen.size).toBe(graph.nodes.length);
  });

  it('is clean data: every edge is valid, every node carries demo provenance, ids are unique', () => {
    expect(buildIndex(graph).warnings).toEqual([]);
    expect(simulate(graph, []).warnings).toEqual([]);
    expect(new Set(graph.nodes.map((n) => n.id)).size).toBe(graph.nodes.length);
    expect(new Set(graph.edges.map((e) => e.id)).size).toBe(graph.edges.length);
    expect(graph.nodes.every((n) => n.source === 'demo')).toBe(true);
    expect(graph.edges.every((e) => e.source === 'demo')).toBe(true);
    expect(new Set(graph.nodes.filter((n) => n.kind === 'team').map((n) => n.label))).toEqual(new Set(['Marketing', 'Operations', 'Legal', 'Product']));
  });

  it('has dependency chains that cross teams', () => {
    const index = buildIndex(graph);
    const teamOf = (issueId: string): string => index.teamOfNode.get(index.epicOfIssue.get(issueId)!.other)!.other;
    const blocks = graph.edges.filter((e) => e.type === 'blocks');
    expect(blocks).toHaveLength(17);
    const crossing = blocks.filter((e) => teamOf(e.from) !== teamOf(e.to as string));
    expect(crossing.length).toBeGreaterThanOrEqual(8);
    const pairs = new Set(crossing.map((e) => `${teamOf(e.from)}>${teamOf(e.to as string)}`));
    for (const pair of [`${T.marketing}>${T.legal}`, `${T.legal}>${T.marketing}`, `${T.legal}>${T.product}`, `${T.product}>${T.ops}`, `${T.marketing}>${T.ops}`]) {
      expect(pairs.has(pair), pair).toBe(true);
    }
  });

  it('expresses every date relative to the reference date, so the demo never goes stale', () => {
    const headline = (ref: string) => {
      const g = buildDemoOrg(ref);
      return DEMO_PRESETS.map((p) => {
        const result = simulate(g, p.shocks);
        return [result.baseline.metrics, result.shocked.metrics, proposeRebalance(g, result).metrics.healed];
      });
    };
    const reference = headline(REF);
    // A Friday, a Saturday (rolls to Monday), a leap day, a year later.
    for (const ref of ['2026-12-11', '2026-12-12', '2028-02-29', '2027-12-09']) expect(headline(ref)).toEqual(reference);
    const later = buildDemoOrg('2027-06-01');
    expect(later.referenceDate).toBe('2027-06-01');
    const launch = later.nodes.find((n) => n.id === G.launch) as { targetDate: string };
    expect(launch.targetDate).toBe(addBusinessDaysIso('2027-06-01', 31));
  });
});

describe('demo org: fragility as designed', () => {
  const report = analyzeFragility(graph);

  it('starts healthy', () => {
    expect(report.metrics).toEqual(BASELINE);
    expect(report.goals.map((g) => [g.goalId, g.commitmentDay, g.projectedFinishDay, g.slipDays, g.confidence.score])).toEqual([
      [G.ready, 22, 17, 0, 100],
      [G.signups, 33, 26, 0, 95],
      [G.launch, 31, 26, 0, 90],
    ]);
    expect(report.goals.find((g) => g.goalId === G.launch)).toMatchObject({ targetDate: '2027-01-21', projectedFinishDate: '2027-01-14' });
  });

  it('has exactly two single points of failure: the launch lead and the legal counsel', () => {
    expect(report.spofs.map((s) => s.personId)).toEqual([P.helena, P.priya]);
    const helena = report.spofs[0]!;
    expect(helena.holds.map((h) => [h.nodeId, h.share, h.sole])).toEqual([
      [D.legal, 1, true],
      [E.legal, 0.6, false],
    ]);
    const priya = report.spofs[1]!;
    expect(priya.holds.map((h) => [h.nodeId, h.share, h.sole])).toEqual([
      [D.messaging, 1, true],
      [D.launchPlan, 0.8696, false],
    ]);
    expect(priya.holds[0]!.reason).toBe('Only active contributor to "Messaging & Positioning Brief".');
    expect(priya.holds[1]!.reason).toBe('Holds 87% of the active knowledge of "Q1 Launch Plan: Quillpond Pro".');
    const bf = Object.fromEntries(report.busFactors.map((b) => [b.nodeId, b.busFactor]));
    expect(bf[E.campaign]).toBe(2);
    expect(bf[E.pricing]).toBe(2);
    expect(bf[E.ops]).toBe(2);
  });

  it('has one silently divergent doc: the pricing decision record', () => {
    expect(report.divergences).toHaveLength(1);
    expect(report.divergences[0]).toMatchObject({ docId: D.pricing, workId: E.pricing, modifiedAt: '2026-12-04', reviewedAt: '2026-11-23', startedAt: '2026-11-18' });
    expect(report.divergences[0]!.reason).toBe(
      '"Pricing Decision Record" changed on 2026-12-04, after "Pricing & Packaging" (QPD-1) started on 2026-11-18, and was last reviewed on 2026-11-23.',
    );
  });

  it('has an overloaded lead and an obvious backup with headroom on the same team', () => {
    const load = Object.fromEntries(report.workloads.map((w) => [w.personId, w]));
    expect(load[P.priya]).toMatchObject({ loadDaysPerWeek: 5.25, capacityDaysPerWeek: 5, headroomEffortDays: 0, utilization: 1.05 });
    expect(load[P.dana]).toMatchObject({ loadDaysPerWeek: 2.25, headroomEffortDays: 11, utilization: 0.45 });
    expect(load[P.kofi]).toMatchObject({ capacityDaysPerWeek: 3, headroomEffortDays: 6 }); // the only other lawyer is part-time
  });
});

describe('preset: Lose the launch lead', () => {
  const p = preset('lose-launch-lead');
  const result = simulate(graph, p.shocks);
  const plan = proposeRebalance(graph, result);

  it('has the advertised name and shock', () => {
    expect(p.name).toBe('Lose the launch lead');
    expect(p.shocks).toEqual([{ type: 'remove_person', personId: P.priya }]);
  });

  it('headline numbers: baseline / shocked / healed', () => {
    expect(result.baseline.metrics).toEqual(BASELINE);
    expect(result.shocked.metrics).toEqual({
      shipConfidence: 54,
      blockedItems: 7,
      orphanedItems: 3,
      orphanedDocs: 1,
      projectedSlipDays: 9,
      spofCount: 5,
      atRiskGoals: 3,
      divergentDocs: 1,
    });
    expect(plan.metrics.healed).toEqual({
      shipConfidence: 88,
      blockedItems: 0,
      orphanedItems: 0,
      orphanedDocs: 0,
      projectedSlipDays: 0,
      spofCount: 5,
      atRiskGoals: 0,
      divergentDocs: 1,
    });
    expect(plan.recovery).toEqual({
      shipConfidence: { baseline: 94, shocked: 54, healed: 88 },
      projectedSlipDays: { baseline: 0, shocked: 9, healed: 0 },
      confidenceRecovered: 0.85, // most of the damage, not all of it
    });
  });

  it('cascades in three waves and reaches every goal', () => {
    expect(wave(result, 0)).toEqual([P.priya]);
    // Wave 1: what she held. Three work items, the epic she owned, the two docs she wrote.
    expect(wave(result, 1)).toEqual([D.messaging, D.launchPlan, E.campaign, I.goNoGo, I.messaging, I.press].sort());
    // Wave 2: work in Legal, Marketing, Product and Ops that waits on her messaging.
    expect(wave(result, 2)).toEqual([I.claims, I.landing, I.paid, I.faq].sort());
    // Wave 3: what waits on that, the other teams' epics, and all three goals.
    expect(wave(result, 3)).toEqual([E.legal, E.ops, E.web, G.launch, G.ready, G.signups, I.emails].sort());
    expect(result.impacts).toHaveLength(18);
    expect(impactOf(result, D.messaging)).toMatchObject({ kind: 'orphaned_doc', severity: 'high' });
    expect(impactOf(result, D.launchPlan)).toMatchObject({ kind: 'knowledge_loss' });
    expect(impactOf(result, I.messaging)).toMatchObject({ kind: 'orphaned', slipDays: 11 });
    expect(impactOf(result, I.claims)).toMatchObject({ kind: 'blocked', severity: 'critical', slipDays: 12 });
    expect(impactOf(result, G.launch)).toMatchObject({ kind: 'at_risk', severity: 'high', slipDays: 14, wave: 3 });
    expect(result.shocked.goals.map((g) => [g.goalId, g.projectedFinishDay, g.slipDays, g.confidence.score])).toEqual([
      [G.ready, 24, 2, 71],
      [G.signups, 40, 7, 48],
      [G.launch, 40, 9, 45],
    ]);
  });

  it('explains why the GA goal is at risk in plain English', () => {
    expect(impactOf(result, G.launch).causalChain.map((s) => s.reason)).toEqual([
      'Priya Raman leaves the organisation.',
      '"Launch run-of-show and go / no-go" (QMK-8) was assigned to Priya Raman and now has no owner.',
      '"Launch Campaign" (QMK-1) cannot finish before its work item "Launch run-of-show and go / no-go" (QMK-8), which has no owner and now finishes 14 business days later.',
      '"Quillpond Pro is generally available" (QP-G1) depends on "Launch Campaign" (QMK-1), which now finishes 14 business days later; the goal is now projected for 2027-02-03, 9 business days past its commitment.',
    ]);
    // A cross-team third-order impact: Marketing -> Legal -> Marketing.
    expect(impactOf(result, I.emails).causalChain.map((s) => [s.fromId, s.toId])).toEqual([
      [P.priya, P.priya],
      [P.priya, I.messaging],
      [I.messaging, I.claims],
      [I.claims, I.emails],
    ]);
  });

  it('rescue plan: the co-author takes the messaging, the rest is spread across Marketing', () => {
    expect(plan.actions.map((a) => a.id)).toEqual([
      `reassign:${I.messaging}`,
      `handover:${I.messaging}`,
      `reassign:${I.goNoGo}`,
      `handover:${I.goNoGo}`,
      `split:${I.press}`,
      `handover:${I.press}:${P.lena}`,
      `handover:${I.press}:${P.mateo}`,
      `reassign:${E.campaign}`,
      `doc:${D.messaging}`,
    ]);
    const messaging = plan.actions[0] as ReassignIssueAction;
    expect(messaging).toMatchObject({ toPersonId: P.dana, fromPersonId: P.priya, rampUpFactor: 1.34, effortDaysBefore: 6, effortDaysAfter: 8.04 });
    expect(messaging.candidate.breakdown).toEqual({ docContribution: 0.1304, epicExperience: 0.28, domainExperience: 0.5, sameTeam: 1, headroom: 1 });
    expect(messaging.candidate.score).toBe(54.5);
    expect(messaging.candidate.rationale).toBe(
      'Dana Okafor is the only remaining contributor to "Q1 Launch Plan: Quillpond Pro" (13% of its content), already carries 28% of "Launch Campaign" (QMK-1), has worked in the same project, is on the Marketing team and has 11 days of headroom for the 8 days this needs.',
    );
    expect(messaging.alternatives.map((c) => c.personId)).toEqual([P.mateo, P.lena, P.ingrid]);
    expect((plan.actions[2] as ReassignIssueAction).toPersonId).toBe(P.mateo);
    const split = plan.actions[4] as SplitTaskAction;
    expect(split.parts.map((part) => [part.personId, part.effortDays])).toEqual([[P.lena, 4.5], [P.mateo, 3.5]]);
    expect(plan.actions[7]).toMatchObject({ role: 'owner', toPersonId: P.dana });
    expect(plan.actions[8]).toMatchObject({ type: 'doc_handoff', toPersonId: P.dana });
    expect(plan.unresolved).toEqual([]);
    expect(plan.notes).toEqual(['5 epics and docs still depend on a single person after the plan (4 before the shock); pair a second person on them when capacity allows.']);
    // Nobody is pushed past capacity, and nobody outside Marketing is pulled in.
    for (const w of plan.healed.workloads) expect(w.utilization).toBeLessThanOrEqual(1);
    expect(plan.healed.goals.map((g) => [g.goalId, g.projectedFinishDay, g.slipDays, g.confidence.score])).toEqual([
      [G.ready, 17, 0, 100],
      [G.signups, 30, 0, 87],
      [G.launch, 30, 0, 80], // four days later than before the shock, one day inside the target
    ]);
  });

  it('Monte Carlo tells the same story with uncertainty', () => {
    const sampled = simulate(graph, p.shocks, { monteCarlo: { runs: 500, seed: 7 } });
    const launch = sampled.monteCarlo!.goals.find((g) => g.goalId === G.launch)!;
    expect(launch.baseline).toMatchObject({ p50: 0, missProbability: 0.084 });
    expect(launch.shocked).toEqual({ p50: 15, p80: 19, p95: 23, mean: 15.39, missProbability: 1 });
    const healed = proposeRebalance(graph, sampled).healedMonteCarlo!.goals.find((g) => g.goalId === G.launch)!.healed;
    expect(healed).toMatchObject({ p50: 2, p80: 4, p95: 6, missProbability: 0.798 }); // on time on paper, with one day of buffer
  });
});

describe('preset: Legal review slips 2 weeks', () => {
  const p = preset('legal-review-slips');
  const result = simulate(graph, p.shocks);
  const plan = proposeRebalance(graph, result);

  it('has the advertised name and shock', () => {
    expect(p.name).toBe('Legal review slips 2 weeks');
    expect(p.shocks).toEqual([{ type: 'slip', nodeId: E.legal, businessDays: 10 }]);
  });

  it('headline numbers: baseline / shocked / healed', () => {
    expect(result.baseline.metrics).toEqual(BASELINE);
    expect(result.shocked.metrics).toEqual({
      shipConfidence: 68,
      blockedItems: 6,
      orphanedItems: 0,
      orphanedDocs: 0,
      projectedSlipDays: 5,
      spofCount: 4,
      atRiskGoals: 2,
      divergentDocs: 1,
    });
    expect(plan.metrics.healed).toEqual({
      shipConfidence: 74,
      blockedItems: 6, // a slip cannot be un-slipped: the same work still waits on Legal
      orphanedItems: 0,
      orphanedDocs: 0,
      projectedSlipDays: 0,
      spofCount: 4,
      atRiskGoals: 0,
      divergentDocs: 1,
    });
    expect(plan.recovery.confidenceRecovered).toBe(0.2308);
  });

  it('crosses from Legal into Marketing, Product and Ops', () => {
    expect(wave(result, 0)).toEqual([E.legal]);
    expect(wave(result, 1)).toEqual([G.launch, I.claims, I.dpa, I.terms].sort());
    expect(wave(result, 2)).toEqual([I.checkout, I.emails, I.press, I.faq].sort());
    expect(wave(result, 3)).toEqual([E.campaign, E.ops, E.web, G.ready, G.signups, I.goNoGo].sort());
    const index = buildIndex(graph);
    const teams = new Set(wave(result, 2).map((id) => index.teamOfNode.get(index.epicOfIssue.get(id)!.other)!.other));
    expect(teams).toEqual(new Set([T.marketing, T.product, T.ops]));
    // Inside the slipped epic the sequencing is unchanged: claims still follows terms, both exactly 10 days later.
    expect(impactOf(result, I.terms).slipDays).toBe(10);
    expect(impactOf(result, I.claims).slipDays).toBe(10);
    expect(impactOf(result, I.press).causalChain.map((s) => s.reason)).toEqual([
      '"Legal & Compliance Review" (QLG-1) slips by 10 business days.',
      '"Approve launch marketing claims" (QLG-3) is part of "Legal & Compliance Review" (QLG-1); its remaining work shifts by 10 business days.',
      '"Press and partner outreach kit" (QMK-6) cannot start until "Approve launch marketing claims" (QLG-3) is finished, which now finishes 10 business days later.',
    ]);
  });

  it('rescue plan: nothing is orphaned, so it buys time by putting a second person on the critical path', () => {
    expect(plan.actions.filter((a) => a.type !== 'create_handover_task').map((a) => a.summary)).toEqual([
      'Split "Press and partner outreach kit" (QMK-6) between Priya Raman (4d) and Dana Okafor (4d).',
      'Split "Finalize launch messaging and positioning" (QMK-3) between Priya Raman (3d) and Dana Okafor (3d).',
      'Split "Launch run-of-show and go / no-go" (QMK-8) between Priya Raman (1.5d) and Mateo Alvarez (1.5d).',
    ]);
    expect(plan.healed.goals.map((g) => [g.goalId, g.projectedFinishDay, g.slipDays])).toEqual([
      [G.ready, 21, 0],
      [G.signups, 31, 0],
      [G.launch, 31, 0],
    ]);
    expect(plan.notes).toEqual([]);
  });
});

describe('preset: Marketing capacity cut 50%', () => {
  const p = preset('marketing-capacity-cut');
  const result = simulate(graph, p.shocks);
  const plan = proposeRebalance(graph, result);

  it('has the advertised name and shock', () => {
    expect(p.name).toBe('Marketing capacity cut 50%');
    expect(p.shocks).toEqual([{ type: 'cut_capacity', teamId: T.marketing, percent: 50 }]);
  });

  it('headline numbers: baseline / shocked / healed', () => {
    expect(result.baseline.metrics).toEqual(BASELINE);
    expect(result.shocked.metrics).toEqual({
      shipConfidence: 67,
      blockedItems: 0,
      orphanedItems: 0,
      orphanedDocs: 0,
      projectedSlipDays: 16,
      spofCount: 4,
      atRiskGoals: 2,
      divergentDocs: 1,
    });
    expect(plan.metrics.healed).toEqual({
      shipConfidence: 89,
      blockedItems: 0,
      orphanedItems: 0,
      orphanedDocs: 0,
      projectedSlipDays: 1,
      spofCount: 3,
      atRiskGoals: 1,
      divergentDocs: 1,
    });
    expect(plan.recovery.projectedSlipDays).toEqual({ baseline: 0, shocked: 16, healed: 1 });
  });

  it('slows the four marketers and everything behind them', () => {
    expect(wave(result, 0)).toEqual([T.marketing]);
    expect(wave(result, 1)).toEqual([P.dana, P.lena, P.mateo, P.priya].sort());
    expect(wave(result, 2)).toEqual([I.emails, I.goNoGo, I.messaging, I.paid, I.press, I.visuals].sort());
    expect(result.impacts.every((i) => i.kind !== 'orphaned' && i.kind !== 'blocked')).toBe(true);
    expect(impactOf(result, I.goNoGo)).toMatchObject({ kind: 'delayed', slipDays: 21, severity: 'critical' });
    expect(impactOf(result, G.ready)).toMatchObject({ kind: 'at_risk', severity: 'low', slipDays: 3 }); // later, still inside its date
  });

  it('rescue plan: pulls in people from other teams and says they start cold', () => {
    const outside = plan.notes.filter((n) => n.includes('without prior context'));
    expect(outside).toHaveLength(3);
    expect(plan.notes[plan.notes.length - 1]).toBe('The plan does not recover everything: the worst deliverable is still projected 1 business day late (was 16).');
    for (const w of plan.healed.workloads) expect(w.utilization).toBeLessThanOrEqual(1.0001);
    expect(plan.healed.goals.find((g) => g.goalId === G.launch)).toMatchObject({ projectedFinishDay: 32, slipDays: 1 });
  });
});

describe('the second single point of failure', () => {
  it('losing the legal counsel also cascades in three waves to the launch goal, and the plan is honest about the gap', () => {
    const result = simulate(graph, [{ type: 'remove_person', personId: P.helena }]);
    expect(result.shocked.metrics).toMatchObject({ shipConfidence: 67, orphanedItems: 2, orphanedDocs: 1, blockedItems: 6, projectedSlipDays: 4 });
    expect(wave(result, 1)).toEqual([D.legal, E.legal, I.claims, I.terms].sort());
    expect(wave(result, 2)).toEqual([I.checkout, I.emails, I.press, I.faq].sort());
    expect(wave(result, 3)).toContain(G.launch);
    expect(impactOf(result, D.legal)).toMatchObject({ kind: 'orphaned_doc', severity: 'critical' });
    const plan = proposeRebalance(graph, result);
    expect(plan.metrics.healed).toMatchObject({ shipConfidence: 89, orphanedItems: 0, orphanedDocs: 0, projectedSlipDays: 0 });
    // The part-time paralegal can take one item; the other goes to somebody without legal context, and the plan says so.
    expect((plan.actions[0] as ReassignIssueAction).toPersonId).toBe(P.kofi);
    expect(plan.notes[0]).toBe('Rafael Costa takes "Approve launch marketing claims" (QLG-3) without prior context (ramp-up x1.47): nobody familiar with it had the headroom.');
  });
});

describe('seeding blueprint', () => {
  const blueprint = demoSeedBlueprint(REF);

  it('describes the same org as the graph', () => {
    expect(graphFromBlueprint(blueprint)).toEqual(graph);
    expect(blueprint).toMatchObject({ label: 'blastradius-demo', company: 'Quillpond', name: 'Q1 Product & Marketing Launch', referenceDate: REF });
    expect(DEMO_LABEL).toBe('blastradius-demo');
    expect(DEMO_COMPANY).toBe('Quillpond');
    expect(blueprint.projects.map((p) => p.key)).toEqual(['QMK', 'QOP', 'QLG', 'QPD']);
    expect(blueprint.projects.every((p) => p.template === 'business')).toBe(true);
    expect([blueprint.personas.length, blueprint.teams.length, blueprint.goals.length, blueprint.epics.length, blueprint.issues.length, blueprint.links.length, blueprint.pages.length]).toEqual([11, 4, 3, 6, 15, 17, 7]);
  });

  it('gives everything a stable key and the demo label, and references only things it defines', () => {
    const keys = [...blueprint.epics, ...blueprint.issues].map((x) => x.key);
    expect(new Set(keys).size).toBe(keys.length);
    const projectKeys = new Set(blueprint.projects.map((p) => p.key));
    for (const item of [...blueprint.epics, ...blueprint.issues]) {
      expect(item.labels).toContain(DEMO_LABEL);
      expect(projectKeys.has(item.projectKey)).toBe(true);
      expect(item.key.startsWith(`${item.projectKey}-`)).toBe(true);
      expect(item.description.length).toBeGreaterThan(20);
    }
    const personas = new Set(blueprint.personas.map((x) => x.demoKey));
    const epics = new Set(blueprint.epics.map((x) => x.demoKey));
    const issues = new Set(blueprint.issues.map((x) => x.demoKey));
    for (const issue of blueprint.issues) {
      expect(epics.has(issue.epic)).toBe(true);
      expect(personas.has(issue.assignee)).toBe(true);
      // An issue lives in the project of its epic.
      expect(blueprint.epics.find((e) => e.demoKey === issue.epic)!.projectKey).toBe(issue.projectKey);
    }
    for (const link of blueprint.links) expect(issues.has(link.from) && issues.has(link.to)).toBe(true);
    for (const page of blueprint.pages) {
      expect(page.labels).toContain(DEMO_LABEL);
      expect(page.spaceKey).toBe(blueprint.space.key);
      expect(page.outline.length).toBeGreaterThanOrEqual(4);
      expect(personas.has(page.owner)).toBe(true);
      for (const target of page.documents) expect(epics.has(target) || issues.has(target)).toBe(true);
      for (const c of page.contributors) expect(personas.has(c.persona)).toBe(true);
    }
    expect(blueprint.pages.map((x) => x.docType).sort()).toEqual(['decision', 'guideline', 'plan', 'review', 'runbook', 'spec', 'spec']);
    // Same keys for any reference date: the seeder can find and reset what it created.
    const other = demoSeedBlueprint('2027-06-01');
    expect(other.issues.map((x) => [x.demoKey, x.key])).toEqual(blueprint.issues.map((x) => [x.demoKey, x.key]));
    expect(other.issues[0]!.dueDate).not.toBe(blueprint.issues[0]!.dueDate);
  });

  it('ships exactly the three named presets, all pointing at real nodes', () => {
    expect(DEMO_PRESETS.map((p) => p.name)).toEqual(['Lose the launch lead', 'Legal review slips 2 weeks', 'Marketing capacity cut 50%']);
    const ids = new Set(graph.nodes.map((n) => n.id));
    for (const p of DEMO_PRESETS) {
      const result = simulate(graph, p.shocks);
      expect(result.warnings).toEqual([]);
      expect(result.shocks).toEqual(p.shocks);
      for (const id of result.epicentres) expect(ids.has(id)).toBe(true);
      // Every impacted node is explained from an epicentre.
      for (const impact of result.impacts) {
        expect(impact.causalChain[0]!.edgeType).toBe('shock');
        expect(impact.causalChain.length).toBe(impact.hop + 1);
      }
    }
  });
});
