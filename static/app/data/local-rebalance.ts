/**
 * The local stand-in for a conversation with the Rebalance agent.
 *
 * There is no language model here and nothing is sent anywhere. Each reply is
 * assembled from what the engine returned for the scenario on screen (the
 * `simulate` result and the `proposeRebalance` plan), in the order the real
 * agent's prompt asks for. The UI labels it as a local simulation.
 */

import type { NodeId, OrgGraph, RescuePlan, SimulationResult } from '../../../src/engine';

export interface ChatTable {
  columns: string[];
  rows: string[][];
}

export interface ChatMessage {
  from: 'you' | 'rebalance';
  text: string;
  bullets?: string[];
  table?: ChatTable;
  /** A question the user answers with buttons. */
  ask?: 'confirm-apply';
}

export function rebalancePrompt(shockSentences: string[], projectKey: string | null): string {
  const where = projectKey ? ` in project ${projectKey}` : '';
  if (shockSentences.length === 0) return `Who is a single point of failure${where}?`;
  const what = shockSentences.length === 1 ? shockSentences[0]! : shockSentences.join('; ');
  return `What breaks${where} if ${what.replace(/\.$/, '')}? Simulate it, then propose a rebalance plan.`;
}

export function buildRebalanceConversation(input: {
  graph: OrgGraph;
  result: SimulationResult;
  plan: RescuePlan;
  prompt: string;
}): ChatMessage[] {
  const { graph, result, plan } = input;
  const label = (id: NodeId | null): string => {
    if (!id) return 'Nobody';
    const node = graph.nodes.find((n) => n.id === id);
    return node ? (node.label ?? '').trim() || node.key || 'Untitled' : 'Unknown';
  };
  const b = result.baseline.metrics;
  const s = result.shocked.metrics;
  const cascades = [...result.impacts]
    .filter((i) => i.wave > 0)
    .sort((x, y) => y.slipDays - x.slipDays || y.causalChain.length - x.causalChain.length || (x.nodeId < y.nodeId ? -1 : 1))
    .slice(0, 3)
    .map((i) => i.causalChain.map((step) => step.reason).join(' → '));

  const rows: string[][] = [];
  for (const action of plan.actions) {
    if (action.type === 'reassign_issue') {
      rows.push([
        action.issueKey ?? label(action.issueId),
        label(action.fromPersonId),
        `${label(action.toPersonId)}${action.role === 'owner' ? ' (owner)' : ''}`,
        action.candidate.rationale,
      ]);
    } else if (action.type === 'split_task') {
      rows.push([
        action.issueKey ?? label(action.issueId),
        label(action.fromPersonId),
        action.parts.map((p) => `${label(p.personId)} (${p.effortDays}d)`).join(' + '),
        action.parts.map((p) => p.candidate?.rationale).filter((r): r is string => !!r).join(' '),
      ]);
    } else if (action.type === 'doc_handoff') {
      rows.push([label(action.docId), label(action.fromPersonId), label(action.toPersonId), action.candidate.rationale]);
    }
  }
  const handovers = plan.actions.filter((a) => a.type === 'create_handover_task').length;
  const r = plan.recovery;
  const caveats = [...plan.unresolved.map((u) => `${label(u.nodeId)}: ${u.reason}`), ...plan.notes];

  return [
    { from: 'you', text: input.prompt },
    {
      from: 'rebalance',
      text: `Simulated. Ship Confidence drops from ${b.shipConfidence} to ${s.shipConfidence}.`,
      bullets: [
        `Blocked work items: ${b.blockedItems} → ${s.blockedItems}`,
        `Orphaned pages: ${b.orphanedDocs} → ${s.orphanedDocs}`,
        `Projected slip: ${b.projectedSlipDays} → ${s.projectedSlipDays} business days`,
        ...cascades.map((c, i) => `Cascade ${i + 1}: ${c}`),
      ],
    },
    {
      from: 'rebalance',
      text:
        rows.length > 0
          ? `Here is the least-damage plan I found (${plan.evaluations} candidate plans evaluated).`
          : 'I found no reassignment that improves this scenario.',
      ...(rows.length > 0 ? { table: { columns: ['Work item', 'Current owner', 'Proposed owner', 'Evidence'], rows } } : {}),
    },
    {
      from: 'rebalance',
      text: `Predicted recovery: Ship Confidence ${r.shipConfidence.shocked} → ${r.shipConfidence.healed} (it was ${r.shipConfidence.baseline}), slip ${r.projectedSlipDays.shocked} → ${r.projectedSlipDays.healed} business days.`,
      ...(caveats.length > 0 ? { bullets: caveats.map((c) => `Not fixed: ${c}`) } : {}),
    },
    ...(rows.length > 0
      ? [
          {
            from: 'rebalance' as const,
            text: `Applying this would change ${rows.length} item${rows.length === 1 ? '' : 's'} and create ${handovers} handover task${handovers === 1 ? '' : 's'}. Nothing changes until you say yes. Apply it?`,
            ask: 'confirm-apply' as const,
          },
        ]
      : []),
  ];
}
