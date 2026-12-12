/**
 * Teamwork Graph reads through the bridge (`requestTeamworkGraph`), merged
 * into a graph the backend already built.
 *
 * The backend normally does every read (see docs/PLATFORM_NOTES.md section 2: the
 * bridge path has returned null team nodes with a 403). This exists so the
 * backend can hand individual reads to the browser when its own call fails,
 * without the UI knowing the difference: the result is the same `GraphEnvelope`
 * with `readVia: 'resolver+bridge'` and every added node and edge marked
 * `source: 'teamwork-graph'`.
 *
 * Preview rules applied here: a call counts only when `data` is present and
 * `errors` is empty; null nodes are skipped; nothing here ever throws.
 */

import { makeEdgeId } from '../../../src/engine';
import type { GraphEdge, GraphNode, NodeId } from '../../../src/engine';
import type { BridgeGraphRequest, GraphEnvelope } from './types';

export interface TeamworkGraphResponse {
  data?: Record<string, unknown> | null;
  errors?: Array<Record<string, unknown>> | null;
}

export type TeamworkGraphCall = (query: string, variables: Record<string, unknown>) => Promise<TeamworkGraphResponse>;

interface Patch {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

function rows(response: TeamworkGraphResponse): Array<Record<string, unknown>> | null {
  if (!response || !response.data || (Array.isArray(response.errors) && response.errors.length > 0)) return null;
  const out: Array<Record<string, unknown>> = [];
  for (const field of Object.values(response.data)) {
    const edges = (field as { edges?: unknown } | null)?.edges;
    if (!Array.isArray(edges)) continue;
    for (const edge of edges) {
      const node = (edge as { node?: unknown } | null)?.node;
      // The Preview returns `node: null` for app accounts and for teams it may not read.
      if (node && typeof node === 'object') out.push(node as Record<string, unknown>);
    }
  }
  return out;
}

const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value : null);

function mapRows(request: BridgeGraphRequest, found: Array<Record<string, unknown>>, personIdOf: (accountId: string) => NodeId): Patch {
  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];
  const source = 'teamwork-graph' as const;
  for (const row of found) {
    const id = text(row.id);
    if (!id) continue;
    if (request.map === 'person-teams' && row.__typename === 'AtlassianTeam') {
      const teamId = `team:${id}`;
      nodes.push({ id: teamId, kind: 'team', label: text(row.displayName) ?? 'Team', source });
      edges.push({ id: makeEdgeId('member_of', request.subjectNodeId, teamId), type: 'member_of', from: request.subjectNodeId, to: teamId, source });
    } else if (request.map === 'page-contributors' && row.__typename === 'AtlassianUser') {
      const accountId = text(row.accountId) ?? id;
      const personId = personIdOf(accountId);
      nodes.push({ id: personId, kind: 'person', label: text(row.name) ?? 'Unknown person', source });
      edges.push({
        id: makeEdgeId('contributed_to', personId, request.subjectNodeId),
        type: 'contributed_to',
        from: personId,
        to: request.subjectNodeId,
        source,
      });
    } else if (request.map === 'workitem-goals' && row.__typename === 'AtlassianGoal') {
      const goalId = `goal:${id}`;
      nodes.push({
        id: goalId,
        kind: 'goal',
        label: text(row.name) ?? 'Goal',
        key: text(row.key),
        url: text(row.url),
        targetDate: text(row.dueDateEndedAt)?.slice(0, 10) ?? null,
        source,
      });
      edges.push({ id: makeEdgeId('supports', request.subjectNodeId, goalId), type: 'supports', from: request.subjectNodeId, to: goalId, source });
    }
  }
  return { nodes, edges };
}

/**
 * Run the bridge requests of an envelope and merge what comes back. Nodes and
 * edges the backend already sent win; the bridge only adds.
 */
export async function enrichThroughBridge(envelope: GraphEnvelope, call: TeamworkGraphCall): Promise<GraphEnvelope> {
  const requests = envelope.bridgeRequests ?? [];
  if (requests.length === 0) return envelope;

  const nodes = new Map(envelope.graph.nodes.map((n) => [n.id, n]));
  const edges = new Map(envelope.graph.edges.map((e) => [e.id, e]));
  const knownPeople = new Map<string, NodeId>();
  for (const node of envelope.graph.nodes) {
    if (node.kind === 'person' && node.id.startsWith('person:')) knownPeople.set(node.id.slice('person:'.length), node.id);
  }
  const personIdOf = (accountId: string): NodeId => knownPeople.get(accountId) ?? `person:${accountId}`;

  let answered = 0;
  let failed = 0;
  let added = 0;
  for (const request of requests) {
    if (!nodes.has(request.subjectNodeId)) continue;
    let found: Array<Record<string, unknown>> | null = null;
    try {
      found = rows(await call(request.query, request.variables));
    } catch {
      found = null;
    }
    if (!found) {
      failed += 1;
      continue;
    }
    answered += 1;
    const patch = mapRows(request, found, personIdOf);
    for (const node of patch.nodes) {
      if (!nodes.has(node.id)) {
        nodes.set(node.id, node);
        added += 1;
      }
    }
    for (const edge of patch.edges) {
      if (!edges.has(edge.id)) {
        edges.set(edge.id, edge);
        added += 1;
      }
    }
  }

  const notes = [...envelope.provenance.notes];
  if (failed > 0) {
    notes.push(`${failed} of ${requests.length} Teamwork Graph reads returned nothing usable; the graph uses Jira and Confluence data there.`);
  }
  return {
    graph: { ...envelope.graph, nodes: [...nodes.values()], edges: [...edges.values()] },
    provenance: {
      ...envelope.provenance,
      readVia: answered > 0 ? 'resolver+bridge' : envelope.provenance.readVia,
      teamworkGraph:
        answered === 0
          ? envelope.provenance.teamworkGraph
          : failed > 0
            ? 'partial'
            : added > 0 || envelope.provenance.teamworkGraph === 'ok'
              ? 'ok'
              : envelope.provenance.teamworkGraph,
      notes,
      partial: envelope.provenance.partial || failed > 0,
    },
    bridgeRequests: null,
  };
}
