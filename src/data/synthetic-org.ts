/**
 * Seeded synthetic org generator, for benchmarks, fuzz tests and stress-testing
 * the canvas. Same seed, same graph. Names are generic placeholders.
 */

import { addBusinessDaysIso, addCalendarDaysIso } from '../engine/dates';
import { makeEdgeId } from '../engine/graph';
import { mulberry32 } from '../engine/prng';
import type { EdgeType, GraphEdge, GraphNode, IsoDate, NodeId, OrgGraph, Priority, WorkStatus } from '../engine/types';

export interface SyntheticOptions {
  /** Approximate total number of nodes. Default 1000. */
  nodes?: number;
  seed?: number;
  referenceDate?: IsoDate;
  /** 0-1: share of attributes and ownership edges left out, to imitate sparse real data. Default 0.1. */
  sparsity?: number;
  /** Add a few `blocks` edges that close cycles. Default false. */
  cycles?: boolean;
}

export function buildSyntheticOrg(options: SyntheticOptions = {}): OrgGraph {
  const total = Math.max(12, Math.floor(options.nodes ?? 1000));
  const rng = mulberry32(options.seed ?? 42);
  const referenceDate = options.referenceDate ?? '2026-01-05';
  const sparsity = Math.min(1, Math.max(0, options.sparsity ?? 0.1));
  const pick = (n: number): number => Math.floor(rng() * n);
  const missing = (): boolean => rng() < sparsity;
  const pad = (n: number): string => String(n).padStart(4, '0');

  // Rough proportions of a real workspace: mostly issues, a tenth people.
  const personCount = Math.max(3, Math.round(total * 0.1));
  const teamCount = Math.max(1, Math.round(personCount / 7));
  const goalCount = Math.max(1, Math.round(total * 0.01));
  const epicCount = Math.max(2, Math.round(total * 0.07));
  const docCount = Math.max(1, Math.round(total * 0.12));
  const issueCount = Math.max(1, total - personCount - teamCount - goalCount - epicCount - docCount);

  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];
  const seen = new Set<string>();
  const edge = (type: EdgeType, from: NodeId, to: NodeId, extra?: Partial<GraphEdge>): void => {
    const id = makeEdgeId(type, from, to);
    if (from === to || seen.has(id)) return;
    seen.add(id);
    edges.push({ id, type, from, to, source: 'demo', ...extra });
  };
  const priorities: Priority[] = ['low', 'medium', 'medium', 'high', 'high', 'critical'];
  const statuses: WorkStatus[] = ['todo', 'todo', 'todo', 'in_progress', 'in_progress', 'blocked', 'done'];

  const teams = Array.from({ length: teamCount }, (_, i) => `team:${pad(i)}`);
  const persons = Array.from({ length: personCount }, (_, i) => `person:${pad(i)}`);
  const goals = Array.from({ length: goalCount }, (_, i) => `goal:${pad(i)}`);
  const epics = Array.from({ length: epicCount }, (_, i) => `epic:${pad(i)}`);
  const issues = Array.from({ length: issueCount }, (_, i) => `issue:${pad(i)}`);
  const docs = Array.from({ length: docCount }, (_, i) => `doc:${pad(i)}`);

  teams.forEach((id, i) => nodes.push({ id, kind: 'team', label: `Team ${i + 1}`, source: 'demo' }));
  persons.forEach((id, i) => {
    nodes.push({
      id,
      kind: 'person',
      label: `Person ${i + 1}`,
      source: 'demo',
      ...(missing() ? {} : { capacityDaysPerWeek: 3 + pick(3), baseLoadDaysPerWeek: pick(3) * 0.5 }),
    });
    edge('member_of', id, teams[i % teamCount]!);
  });
  goals.forEach((id, i) => {
    nodes.push({
      id,
      kind: 'goal',
      label: `Goal ${i + 1}`,
      source: 'demo',
      priority: priorities[pick(priorities.length)]!,
      ...(missing() ? {} : { targetDate: addBusinessDaysIso(referenceDate, 40 + pick(80)) }),
    });
    if (!missing()) edge('owned_by', id, persons[pick(personCount)]!);
  });
  epics.forEach((id, i) => {
    nodes.push({
      id,
      kind: 'epic',
      label: `Epic ${i + 1}`,
      key: `SYN-E${i + 1}`,
      source: 'demo',
      status: 'in_progress',
      priority: priorities[pick(priorities.length)]!,
      projectKey: `P${i % Math.max(1, teamCount)}`,
      ...(missing() ? {} : { startDate: addCalendarDaysIso(referenceDate, -pick(40)) }),
    });
    edge('supports', id, goals[pick(goalCount)]!);
    edge('owned_by_team', id, teams[i % teamCount]!);
    if (!missing()) edge('owned_by', id, persons[pick(personCount)]!);
  });
  issues.forEach((id, i) => {
    const epic = pick(epicCount);
    nodes.push({
      id,
      kind: 'issue',
      label: `Work item ${i + 1}`,
      key: `SYN-${i + 1}`,
      source: 'demo',
      status: statuses[pick(statuses.length)]!,
      priority: priorities[pick(priorities.length)]!,
      projectKey: `P${epic % Math.max(1, teamCount)}`,
      component: `C${pick(8)}`,
      ...(missing() ? {} : { remainingEffortDays: 1 + pick(8) }),
      ...(missing() ? {} : { dueDate: addBusinessDaysIso(referenceDate, 5 + pick(60)) }),
    });
    if (rng() > sparsity * 0.5) edge('child_of', id, epics[epic]!);
    if (!missing()) edge('assigned_to', id, persons[pick(personCount)]!);
    // Dependencies point from lower to higher index, so they are acyclic unless `cycles` is set.
    const blockers = i > 0 && rng() < 0.6 ? 1 + pick(2) : 0;
    for (let k = 0; k < blockers; k++) edge('blocks', issues[pick(i)]!, id);
    if (rng() < 0.15) edge('contributed_to', persons[pick(personCount)]!, id, { weight: 1 + pick(4) });
  });
  docs.forEach((id, i) => {
    const modified = pick(60);
    nodes.push({
      id,
      kind: 'doc',
      label: `Page ${i + 1}`,
      source: 'demo',
      priority: priorities[pick(priorities.length)]!,
      ...(missing() ? {} : { lastModified: addCalendarDaysIso(referenceDate, -modified) }),
      ...(missing() ? {} : { lastOwnerReview: addCalendarDaysIso(referenceDate, -pick(90)) }),
    });
    edge('documents', id, rng() < 0.6 ? epics[pick(epicCount)]! : issues[pick(issueCount)]!);
    const authors = missing() ? 0 : 1 + pick(3);
    for (let k = 0; k < authors; k++) {
      edge('contributed_to', persons[pick(personCount)]!, id, {
        weight: 1 + pick(10),
        lastActivity: addCalendarDaysIso(referenceDate, -pick(260)),
      });
    }
  });
  if (options.cycles) {
    for (let k = 0; k < Math.max(2, Math.round(issueCount * 0.01)); k++) {
      const a = pick(issueCount);
      const b = pick(issueCount);
      edge('blocks', issues[Math.max(a, b)]!, issues[Math.min(a, b)]!);
    }
  }
  return { schemaVersion: 1, referenceDate, name: `Synthetic org (${nodes.length} nodes)`, nodes, edges };
}
