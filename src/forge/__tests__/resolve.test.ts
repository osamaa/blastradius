import { describe, expect, it } from 'vitest';
import { buildDemoOrg, DEMO_IDS, DEMO_PRESETS, demoSeedBlueprint } from '../../data/demo-org';
import { proposeRebalance, simulate } from '../../engine';
import { BRIEF_TITLE, briefTitle, renderBrief } from '../brief';
import type { PersonRef } from '../ingest/types';
import { limitPlan } from '../plans';
import { resolvePerson, resolveShock, resolveTeam, resolveWork, toNumber } from '../resolve';
import type { PlanRecord } from '../store';

const graph = buildDemoOrg('2026-12-09');
const people: PersonRef[] = graph.nodes.filter((n) => n.kind === 'person').map((n) => ({ nodeId: n.id, accountId: null, name: n.label, fictional: true, personaKey: n.id }));
const personaNames = Object.fromEntries(demoSeedBlueprint('2026-12-09').personas.map((p) => [p.demoKey, p.name]));

describe('resolving what the user or the model typed', () => {
  it('finds a person by full name, part of it, or the persona they play', () => {
    expect(resolvePerson(people, personaNames, 'priya raman')).toMatchObject({ status: 'ok', value: { nodeId: DEMO_IDS.people.priya } });
    expect(resolvePerson(people, personaNames, 'Helena')).toMatchObject({ status: 'ok' });
    const cast: PersonRef[] = [{ nodeId: 'person:a1', accountId: 'a1', name: 'Ada Isadora', fictional: false, personaKey: DEMO_IDS.people.priya }];
    expect(resolvePerson(cast, personaNames, 'Priya Raman')).toMatchObject({ status: 'ok', value: { nodeId: 'person:a1' } });
    expect(resolvePerson(cast, personaNames, 'a1')).toMatchObject({ status: 'ok' });
  });

  it('asks instead of guessing', () => {
    const twins: PersonRef[] = [
      { nodeId: 'p1', accountId: '1', name: 'Sam Lee', fictional: false },
      { nodeId: 'p2', accountId: '2', name: 'Sam Okoro', fictional: false },
    ];
    expect(resolvePerson(twins, {}, 'sam')).toEqual({ status: 'ambiguous', options: ['Sam Lee', 'Sam Okoro'] });
    expect(resolvePerson(twins, {}, 'nobody')).toMatchObject({ status: 'not_found' });
    expect(resolvePerson(twins, {}, '')).toMatchObject({ status: 'not_found' });
  });

  it('finds work by key or summary, and teams with or without the word "team"', () => {
    expect(resolveWork(graph, 'qmk-1')).toMatchObject({ status: 'ok', value: { id: DEMO_IDS.epics.campaign } });
    expect(resolveWork(graph, 'legal & compliance')).toMatchObject({ status: 'ok', value: { id: DEMO_IDS.epics.legal } });
    expect(resolveTeam(graph, 'the Marketing team'.replace('the ', ''))).toMatchObject({ status: 'ok', value: { id: DEMO_IDS.teams.marketing } });
    expect(resolveTeam(graph, 'finance')).toMatchObject({ status: 'not_found' });
  });

  it('turns action inputs into engine shocks with the documented defaults', () => {
    expect(resolveShock(graph, people, personaNames, { shockType: 'remove_person', target: 'Priya Raman', magnitude: null })).toMatchObject({ status: 'ok', shock: DEMO_PRESETS[0]!.shocks[0] });
    expect(resolveShock(graph, people, personaNames, { shockType: 'remove_person', target: 'Priya Raman', magnitude: 10 })).toMatchObject({ shock: { type: 'remove_person', outOfOfficeDays: 10 } });
    expect(resolveShock(graph, people, personaNames, { shockType: 'slip_milestone', target: 'QLG-1', magnitude: 2 })).toMatchObject({ status: 'ok', shock: DEMO_PRESETS[1]!.shocks[0] });
    expect(resolveShock(graph, people, personaNames, { shockType: 'slip_milestone', target: 'QLG-1', magnitude: null })).toMatchObject({ shock: { businessDays: 10 } });
    expect(resolveShock(graph, people, personaNames, { shockType: 'cut_capacity', target: 'Marketing', magnitude: null })).toMatchObject({ status: 'ok', shock: DEMO_PRESETS[2]!.shocks[0] });
    expect(resolveShock(graph, people, personaNames, { shockType: 'Cut Capacity', target: 'Marketing', magnitude: 500 })).toMatchObject({ shock: { percent: 95 } });
    expect(resolveShock(graph, people, personaNames, { shockType: 'explode', target: 'x', magnitude: null })).toMatchObject({ status: 'unclear' });
    expect(resolveShock(graph, people, personaNames, { shockType: 'slip_milestone', target: 'NOPE-9', magnitude: 1 })).toMatchObject({ status: 'unclear' });
  });

  it('reads numbers the model sent as text', () => {
    expect([toNumber(2), toNumber('50'), toNumber(' 1.5 '), toNumber(''), toNumber('two'), toNumber(null)]).toEqual([2, 50, 1.5, null, null, null]);
  });
});

describe('plans and the recovery brief', () => {
  const result = simulate(graph, DEMO_PRESETS[0]!.shocks);
  const plan = proposeRebalance(graph, result);

  it('limits a plan to N moves and drops whatever depended on the rest', () => {
    const moves = plan.actions.filter((a) => a.type === 'reassign_issue' || a.type === 'split_task');
    expect(moves.length).toBeGreaterThan(1);
    const limited = limitPlan(plan.actions, 1);
    expect(limited.filter((a) => a.type === 'reassign_issue' || a.type === 'split_task')).toHaveLength(1);
    const kept = new Set(limited.map((a) => a.id));
    expect(limited.every((a) => a.dependsOn.every((id) => kept.has(id) || a.type === 'reassign_issue' || a.type === 'split_task'))).toBe(true);
    expect(limitPlan(plan.actions, null)).toHaveLength(plan.actions.length);
    expect(limitPlan(plan.actions, 0).filter((a) => a.type === 'reassign_issue')).toHaveLength(0);
  });

  it('renders the brief with the measured numbers, escaped content and per-item status', () => {
    const names: PlanRecord['names'] = {};
    for (const node of graph.nodes) names[node.id] = { label: node.label, key: node.kind === 'person' ? null : (node.key ?? null), url: null, accountId: null };
    names[DEMO_IDS.people.dana] = { label: 'Dana <script>', key: null, url: null, accountId: null };
    const first = plan.actions.find((a) => a.type === 'reassign_issue')!;
    const record: PlanRecord = {
      id: 'pl_test',
      title: 'Lose the launch lead & more',
      projectKey: 'MC',
      scenarioId: null,
      shocks: result.shocks,
      createdBy: 'acct-002',
      createdAt: '2026-12-09T18:00:00.000Z',
      demo: true,
      actions: plan.actions,
      unresolved: plan.unresolved,
      notes: plan.notes,
      metrics: plan.metrics,
      recovery: plan.recovery,
      names,
      results: { reassign: { [first.id]: { ok: true, outcome: 'done', detail: 'ok', key: 'MC-77', url: 'https://example-site.atlassian.net/browse/MC-77', at: '2026-12-09T18:01:00.000Z' } }, handover: {}, brief: null },
      log: [{ at: '2026-12-09T18:00:00.000Z', by: 'acct-002', event: 'Plan proposed' }],
    };
    const html = renderBrief(record, { generatedAt: '2026-12-09T18:02:00.000Z', approverName: 'Owen Park', siteUrl: 'https://example-site.atlassian.net' });
    expect(briefTitle(record)).toBe(`${BRIEF_TITLE}: Lose the launch lead & more (pl_test) [blastradius-demo]`);
    expect(html).toContain('<h2>Scenario diff</h2>');
    expect(html).toContain('<h2>Ownership changes</h2>');
    expect(html).toContain('<h2>Decision log</h2>');
    expect(html).toContain(`<strong>${plan.recovery.shipConfidence.baseline}</strong> to <strong>${plan.recovery.shipConfidence.shocked}</strong>`);
    expect(html).toContain('Applied 2026-12-09 (<a href="https://example-site.atlassian.net/browse/MC-77">MC-77</a>)');
    expect(html).toContain('Proposed, not applied');
    expect(html).toContain('Lose the launch lead &amp; more');
    expect(html).not.toContain('<script>');
    expect(html).toContain('Dana &lt;script&gt;');
  });
});
