import { describe, expect, it } from 'vitest';
import { DEMO_IDS, DEMO_PRESETS, buildDemoOrg } from '../../../src/data/demo-org';
import { evaluatePlan, metricsBar, proposeRebalance, simulate } from '../../../src/engine';
import { enrichThroughBridge } from '../data/bridge-graph';
import { sparseOrg } from '../data/fixtures';
import { buildRebalanceConversation, rebalancePrompt } from '../data/local-rebalance';
import type { GraphEnvelope } from '../data/types';
import {
  buildBrief,
  buildHealMarks,
  buildImpactMarks,
  defaultShockFor,
  effectiveSelection,
  groupPlan,
  headlineRows,
  mergeShock,
  scenarioName,
  sourceCounts,
  writeBackOf,
} from '../model/derive';
// @ts-expect-error plain JavaScript module shared with the build script
import { scanText } from '../scripts/bundle-rules.mjs';

const REF = '2026-12-09';
const demo = buildDemoOrg(REF);
const MC = { runs: 500, seed: 7 };

describe('healed Monte Carlo, the way the UI asks for it', () => {
  // useMonteCarlo runs simulate() on the healed copy with the original commitments pinned and reads
  // `.shocked`. That must be the engine's own healedMonteCarlo for the full plan.
  for (const preset of DEMO_PRESETS) {
    it(`matches plan.healedMonteCarlo for "${preset.name}"`, () => {
      const result = simulate(demo, preset.shocks, { monteCarlo: MC });
      const plan = proposeRebalance(demo, result);
      const all = plan.actions.map((a) => a.id);
      const healedGraph = evaluatePlan(demo, result, plan, all).graph;
      const viaUi = simulate(healedGraph, preset.shocks, { commitments: result.commitments, monteCarlo: MC }).monteCarlo!;
      expect(viaUi.overall.shocked).toEqual(plan.healedMonteCarlo!.overall);
      for (const goal of plan.healedMonteCarlo!.goals) {
        expect(viaUi.goals.find((g) => g.goalId === goal.goalId)!.shocked).toEqual(goal.healed);
      }
    });
  }
});

describe('derive', () => {
  const preset = DEMO_PRESETS[0]!;
  const result = simulate(demo, preset.shocks);
  const plan = proposeRebalance(demo, result);

  it('marks every impacted node with its wave, and nothing else', () => {
    const marks = buildImpactMarks(result);
    expect(marks.size).toBe(result.impacts.length);
    for (const impact of result.impacts) {
      expect(marks.get(impact.nodeId)!.wave).toBe(impact.wave);
      expect(marks.get(impact.nodeId)!.epicentre).toBe(impact.wave === 0);
    }
  });

  it('keeps a follow-up only while its prerequisite is approved', () => {
    const groups = groupPlan(plan);
    const withFollowUp = groups.find((g) => g.followUps.length > 0)!;
    const all = new Set(plan.actions.map((a) => a.id));
    expect(effectiveSelection(plan, all)).toHaveLength(plan.actions.length);
    all.delete(withFollowUp.main.id);
    const selection = effectiveSelection(plan, all);
    for (const follow of withFollowUp.followUps) expect(selection).not.toContain(follow.id);
    // The engine agrees: it would skip exactly those.
    const evaluated = evaluatePlan(demo, result, plan, [...all]);
    expect(evaluated.applied.sort()).toEqual([...selection].sort());
  });

  it('calls a node healed only when the engine says it is back on its baseline and not stuck', () => {
    const healed = evaluatePlan(demo, result, plan, plan.actions.map((a) => a.id)).healed;
    const marks = buildHealMarks(result, healed);
    const stuck = new Set([...healed.blockedItemIds, ...healed.orphanedItemIds, ...healed.stalledItemIds]);
    for (const [id, mark] of marks) {
      const node = demo.nodes.find((n) => n.id === id)!;
      if (mark.state !== 'resolved' || node.kind === 'doc') continue;
      expect(stuck.has(id)).toBe(false);
      expect(healed.schedule[id]!.finishDay).toBeLessThanOrEqual(result.baseline.schedule[id]!.finishDay);
    }
    // With nothing approved, nothing is healed.
    const none = buildHealMarks(result, evaluatePlan(demo, result, plan, []).healed);
    expect([...none.values()].filter((m) => m.state === 'resolved')).toHaveLength(0);
  });

  it('builds write-back payloads and a brief from the approved subset only', () => {
    const subset = effectiveSelection(plan, new Set(plan.actions.slice(0, 3).map((a) => a.id)));
    const write = writeBackOf(demo, plan, subset);
    expect(write.reassign.length + write.docHandoffs.length + write.handover.length).toBe(subset.length);
    const healed = evaluatePlan(demo, result, plan, subset).healed;
    const brief = buildBrief({ graph: demo, origin: 'demo-local', result, plan, selected: subset, healed, generatedAt: '2026-12-09T10:00:00Z' });
    expect(brief.title).toBe('BlastRadius Executive Recovery Brief: Lose the launch lead');
    expect(brief.metrics).toEqual(metricsBar(result.baseline.metrics, result.shocked.metrics, healed.metrics));
    expect(brief.decisionLog.filter((d) => d.decision === 'approved').map((d) => d.actionId).sort()).toEqual([...subset].sort());
    expect(brief.decisionLog).toHaveLength(plan.actions.length);
    expect(headlineRows(brief.metrics).map((r) => r.key)).toEqual(['shipConfidence', 'blockedItems', 'orphanedDocs', 'projectedSlipDays', 'spofCount']);
  });

  it('names scenarios, merges shocks per target and knows what can be broken', () => {
    expect(scenarioName(demo, preset.shocks)).toBe('Lose the launch lead');
    expect(scenarioName(demo, [])).toBe('Baseline');
    const twice = mergeShock([{ type: 'slip', nodeId: DEMO_IDS.epics.legal, businessDays: 5 }], { type: 'slip', nodeId: DEMO_IDS.epics.legal, businessDays: 20 });
    expect(twice).toEqual([{ type: 'slip', nodeId: DEMO_IDS.epics.legal, businessDays: 20 }]);
    expect(defaultShockFor(demo.nodes.find((n) => n.kind === 'goal'))).toBeNull();
    expect(defaultShockFor(demo.nodes.find((n) => n.kind === 'doc'))).toBeNull();
    expect(defaultShockFor(demo.nodes.find((n) => n.id === DEMO_IDS.people.priya))).toEqual({ type: 'remove_person', personId: DEMO_IDS.people.priya });
  });

  it('counts sources for the provenance badges', () => {
    expect(sourceCounts(demo)).toEqual([{ source: 'demo', nodes: demo.nodes.length, edges: demo.edges.length }]);
    expect(sourceCounts(sparseOrg(REF)).map((c) => c.source)).toEqual(['teamwork-graph', 'jira', 'confluence']);
    expect(sourceCounts(null)).toEqual([]);
  });
});

describe('the simulated Rebalance conversation', () => {
  it('only says numbers the engine returned', () => {
    const result = simulate(demo, DEMO_PRESETS[0]!.shocks);
    const plan = proposeRebalance(demo, result);
    const chat = buildRebalanceConversation({ graph: demo, result, plan, prompt: rebalancePrompt(['Priya Raman leaves'], null) });
    expect(chat[0]).toEqual({ from: 'you', text: 'What breaks if Priya Raman leaves? Simulate it, then propose a rebalance plan.' });
    const text = JSON.stringify(chat);
    expect(text).toContain(`Ship Confidence drops from ${result.baseline.metrics.shipConfidence} to ${result.shocked.metrics.shipConfidence}`);
    expect(text).toContain(`Ship Confidence ${plan.recovery.shipConfidence.shocked} → ${plan.recovery.shipConfidence.healed}`);
    const table = chat.find((m) => m.table)!.table!;
    expect(table.rows).toHaveLength(plan.actions.filter((a) => a.type !== 'create_handover_task').length);
    expect(chat[chat.length - 1]!.ask).toBe('confirm-apply');
  });
});

describe('Teamwork Graph reads through the bridge', () => {
  const base = (): GraphEnvelope => ({
    graph: sparseOrg(REF),
    provenance: { origin: 'live', readVia: 'resolver', fetchedAt: '2026-12-09T10:00:00Z', teamworkGraph: 'unavailable', notes: [], partial: false },
    bridgeRequests: [
      { id: 'r1', map: 'person-teams', subjectNodeId: 'person:sam-otieno', query: 'query blastradius_userTeams { x }', variables: {} },
      { id: 'r2', map: 'page-contributors', subjectNodeId: 'doc:trail-notes', query: 'query blastradius_pageContributors { x }', variables: {} },
      { id: 'r3', map: 'workitem-goals', subjectNodeId: 'epic:TRL-1', query: 'query blastradius_workItemGoals { x }', variables: {} },
    ],
  });

  it('merges teams, contributors and goals, tagged teamwork-graph, and skips null nodes', async () => {
    const out = await enrichThroughBridge(base(), async (query) => {
      if (query.includes('userTeams')) {
        return { data: { atlassianUserInTeams: { edges: [{ node: { __typename: 'AtlassianTeam', id: 'ari:team/1', displayName: 'Guides' } }, { node: null }] } } };
      }
      if (query.includes('pageContributors')) {
        return { data: { confluencePageContributors: { edges: [{ node: { __typename: 'AtlassianUser', id: 'ari:user/9', accountId: 'nora-lindqvist', name: 'Nora Lindqvist' } }] } } };
      }
      return { data: { jiraWorkItemGoals: { edges: [{ node: { __typename: 'AtlassianGoal', id: 'g7', key: 'TRL-G1', name: 'Guide in print', dueDateEndedAt: '2027-03-01T00:00:00Z' } }] } } };
    });
    const ids = out.graph.nodes.map((n) => n.id);
    expect(ids).toContain('team:ari:team/1');
    expect(ids).toContain('goal:g7');
    // The contributor is a person the backend already sent: no duplicate node, one new edge.
    expect(ids.filter((id) => id === 'person:nora-lindqvist')).toHaveLength(1);
    const added = out.graph.edges.filter((e) => !base().graph.edges.some((b) => b.id === e.id));
    expect(added.map((e) => e.type).sort()).toEqual(['contributed_to', 'member_of', 'supports']);
    expect(added.every((e) => e.source === 'teamwork-graph')).toBe(true);
    expect(out.graph.nodes.find((n) => n.id === 'goal:g7')).toMatchObject({ kind: 'goal', targetDate: '2027-03-01', source: 'teamwork-graph' });
    expect(out.provenance).toMatchObject({ readVia: 'resolver+bridge', teamworkGraph: 'ok', partial: false });
    expect(out.bridgeRequests).toBeNull();
    // The enriched graph still runs through the engine.
    expect(() => simulate(out.graph, [{ type: 'remove_person', personId: 'person:sam-otieno' }])).not.toThrow();
  });

  it('treats errors, exceptions and empty data as a failed read and says so', async () => {
    let call = 0;
    const out = await enrichThroughBridge(base(), async () => {
      call += 1;
      if (call === 1) return { data: { atlassianUserInTeams: { edges: [] } }, errors: [{ message: 'teamsV2 status code is: 403' }] };
      if (call === 2) throw new Error('bridge down');
      return { data: null };
    });
    expect(out.graph.nodes).toHaveLength(base().graph.nodes.length);
    expect(out.provenance.readVia).toBe('resolver');
    expect(out.provenance.partial).toBe(true);
    expect(out.provenance.notes[0]).toContain('3 of 3 Teamwork Graph reads');
  });

  it('returns the envelope untouched when there is nothing to ask', async () => {
    const envelope = { ...base(), bridgeRequests: null };
    expect(await enrichThroughBridge(envelope, async () => ({ data: {} }))).toBe(envelope);
  });
});

describe('bundle rules', () => {
  const rules = (text: string, file: string): string[] => (scanText(text, file) as Array<{ rule: string }>).map((v) => v.rule);

  it('lets namespaces and relative assets through', () => {
    expect(rules('<svg xmlns="http://www.w3.org/2000/svg"></svg>', 'icon.svg')).toEqual([]);
    expect(rules('<script type="module" crossorigin src="./assets/a.js"></script><link rel="stylesheet" href="./assets/a.css">', 'index.html')).toEqual([]);
    expect(rules('const u=`https://${host}/x`;s.evaluate(1);', 'a.js')).toEqual([]);
  });

  it('catches every kind of egress and CSP breach', () => {
    expect(rules('fetch("https://cdn.example.com/x.js")', 'a.js')).toContain('external-url');
    expect(rules('@import url("//fonts.example.com/css");', 'a.css')).toEqual(expect.arrayContaining(['external-url', 'css-import']));
    expect(rules('x=eval("1")', 'a.js')).toContain('eval');
    expect(rules('x=new Function("return 1")', 'a.js')).toContain('new-function');
    expect(rules('new Worker(URL.createObjectURL(b))', 'a.js')).toContain('blob-url');
    expect(rules('//# sourceMappingURL=a.js.map', 'a.js')).toContain('source-map');
    expect(rules('<script>alert(1)</script>', 'index.html')).toContain('inline-script');
    expect(rules('<img src="/logo.png">', 'index.html')).toContain('absolute-asset');
    expect(rules('<body onload="x()">', 'index.html')).toContain('inline-handler');
    expect(rules('a{background:url(data:image/png;base64,AAAA)}', 'a.css')).toContain('absolute-asset');
  });
});
