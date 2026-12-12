import { addBusinessDaysIso } from '../dates';
import { makeEdgeId } from '../graph';
import type { EdgeType, GraphEdge, GraphNode, IsoDate, NodeId, OrgGraph, Priority, WorkStatus } from '../types';

/** A Monday. */
export const REF: IsoDate = '2026-01-05';

/** A date `n` business days after the test reference date. */
export const day = (n: number): IsoDate => addBusinessDaysIso(REF, n);

export class GraphBuilder {
  readonly nodes: GraphNode[] = [];
  readonly edges: GraphEdge[] = [];

  edge(type: EdgeType, from: NodeId, to: NodeId, extra: Partial<GraphEdge> = {}): this {
    this.edges.push({ id: makeEdgeId(type, from, to), type, from, to, source: 'demo', ...extra });
    return this;
  }

  team(id: NodeId): this {
    this.nodes.push({ id, kind: 'team', label: id, source: 'demo' });
    return this;
  }

  person(id: NodeId, opts: { team?: NodeId; capacity?: number; baseLoad?: number; active?: boolean } = {}): this {
    this.nodes.push({
      id,
      kind: 'person',
      label: id,
      source: 'demo',
      capacityDaysPerWeek: opts.capacity ?? 5,
      baseLoadDaysPerWeek: opts.baseLoad ?? 0,
      ...(opts.active === undefined ? {} : { active: opts.active }),
    });
    if (opts.team) this.edge('member_of', id, opts.team);
    return this;
  }

  goal(id: NodeId, opts: { target?: number; priority?: Priority; owner?: NodeId } = {}): this {
    this.nodes.push({
      id,
      kind: 'goal',
      label: id,
      source: 'demo',
      ...(opts.target === undefined ? {} : { targetDate: day(opts.target) }),
      ...(opts.priority ? { priority: opts.priority } : {}),
    });
    if (opts.owner) this.edge('owned_by', id, opts.owner);
    return this;
  }

  epic(id: NodeId, opts: { goal?: NodeId; owner?: NodeId; team?: NodeId; start?: number; status?: WorkStatus; priority?: Priority; effort?: number; projectKey?: string } = {}): this {
    this.nodes.push({
      id,
      kind: 'epic',
      label: id,
      source: 'demo',
      ...(opts.start === undefined ? {} : { startDate: day(opts.start) }),
      ...(opts.status ? { status: opts.status } : {}),
      ...(opts.priority ? { priority: opts.priority } : {}),
      ...(opts.effort === undefined ? {} : { remainingEffortDays: opts.effort }),
      ...(opts.projectKey ? { projectKey: opts.projectKey } : {}),
    });
    if (opts.goal) this.edge('supports', id, opts.goal);
    if (opts.owner) this.edge('owned_by', id, opts.owner);
    if (opts.team) this.edge('owned_by_team', id, opts.team);
    return this;
  }

  issue(
    id: NodeId,
    opts: { epic?: NodeId; assignee?: NodeId; effort?: number; due?: number; status?: WorkStatus; priority?: Priority; blockedBy?: NodeId[]; projectKey?: string; component?: string } = {},
  ): this {
    this.nodes.push({
      id,
      kind: 'issue',
      label: id,
      source: 'demo',
      ...(opts.effort === undefined ? {} : { remainingEffortDays: opts.effort }),
      ...(opts.due === undefined ? {} : { dueDate: day(opts.due) }),
      ...(opts.status ? { status: opts.status } : {}),
      ...(opts.priority ? { priority: opts.priority } : {}),
      ...(opts.projectKey ? { projectKey: opts.projectKey } : {}),
      ...(opts.component ? { component: opts.component } : {}),
    });
    if (opts.epic) this.edge('child_of', id, opts.epic);
    if (opts.assignee) this.edge('assigned_to', id, opts.assignee);
    for (const blocker of opts.blockedBy ?? []) this.edge('blocks', blocker, id);
    return this;
  }

  doc(
    id: NodeId,
    opts: { documents?: NodeId[]; owner?: NodeId; contributors?: Array<[NodeId, number, IsoDate?]>; modified?: IsoDate; reviewed?: IsoDate; priority?: Priority } = {},
  ): this {
    this.nodes.push({
      id,
      kind: 'doc',
      label: id,
      source: 'demo',
      ...(opts.modified ? { lastModified: opts.modified } : {}),
      ...(opts.reviewed ? { lastOwnerReview: opts.reviewed } : {}),
      ...(opts.priority ? { priority: opts.priority } : {}),
    });
    if (opts.owner) this.edge('owned_by', id, opts.owner);
    for (const target of opts.documents ?? []) this.edge('documents', id, target);
    for (const [person, weight, lastActivity] of opts.contributors ?? []) {
      this.edge('contributed_to', person, id, { weight, ...(lastActivity ? { lastActivity } : {}) });
    }
    return this;
  }

  build(): OrgGraph {
    return { schemaVersion: 1, referenceDate: REF, nodes: this.nodes, edges: this.edges };
  }
}

/**
 * The hand-computed graph used across the tests.
 *
 *   p:a (5 d/wk)  p:b (5 d/wk)  p:c (5 d/wk, 2.5 busy => half speed)
 *   e:1 (owner p:a) -> g        e:2 -> g       g target = day 20
 *   i:1  e:1  p:a  4d  due 5
 *   i:2  e:1  p:b  6d  due 12   blocked by i:1
 *   i:3  e:2  p:c  3d  due 18   blocked by i:2
 *   i:4  e:2  p:a  2d  due 15   (queued behind i:1 on p:a)
 *   d:1 documents e:1, written by p:a alone
 *   d:2 documents e:2, written by p:b and p:c (priority high)
 *
 * Baseline by hand (business days from the reference date):
 *   i:1 0-4, i:4 4-6, i:2 4-10, i:3 10-16 (3d at half speed), e:1 10, e:2 16, g 16
 */
export function handGraph(): OrgGraph {
  return new GraphBuilder()
    .team('t:core')
    .team('t:other')
    .person('p:a', { team: 't:core' })
    .person('p:b', { team: 't:core' })
    .person('p:c', { team: 't:other', baseLoad: 2.5 })
    .goal('g', { target: 20 })
    .epic('e:1', { goal: 'g', owner: 'p:a' })
    .epic('e:2', { goal: 'g' })
    .issue('i:1', { epic: 'e:1', assignee: 'p:a', effort: 4, due: 5 })
    .issue('i:2', { epic: 'e:1', assignee: 'p:b', effort: 6, due: 12, blockedBy: ['i:1'] })
    .issue('i:3', { epic: 'e:2', assignee: 'p:c', effort: 3, due: 18, blockedBy: ['i:2'] })
    .issue('i:4', { epic: 'e:2', assignee: 'p:a', effort: 2, due: 15 })
    .doc('d:1', { documents: ['e:1'], contributors: [['p:a', 5]] })
    .doc('d:2', { documents: ['e:2'], contributors: [['p:b', 3], ['p:c', 3]], priority: 'high' })
    .build();
}

export function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value as object)) deepFreeze((value as Record<string, unknown>)[key]);
  }
  return value;
}

/** Finish day of every listed node, as a plain record for compact assertions. */
export function finishDays(schedule: Record<string, { finishDay: number }>, ids: string[]): Record<string, number> {
  return Object.fromEntries(ids.map((id) => [id, schedule[id]!.finishDay]));
}
