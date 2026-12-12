/**
 * Small invented graphs for the local preview: what a nearly empty site looks
 * like. Used by `?graph=empty` and `?graph=sparse`, and by the tests.
 */

import { makeEdgeId } from '../../../src/engine';
import type { GraphEdge, GraphNode, OrgGraph } from '../../../src/engine';

export function emptyOrg(referenceDate: string): OrgGraph {
  return { schemaVersion: 1, referenceDate, name: null, nodes: [], edges: [] };
}

/**
 * Seven nodes, no goals, no teams, one page, one issue with nobody on it and
 * one edge that points at nothing (the Teamwork Graph Preview can return a
 * null owner). Every person and item is invented.
 */
export function sparseOrg(referenceDate: string): OrgGraph {
  const nodes: GraphNode[] = [
    { id: 'person:sam-otieno', kind: 'person', label: 'Sam Otieno', source: 'teamwork-graph' },
    { id: 'person:nora-lindqvist', kind: 'person', label: 'Nora Lindqvist', source: 'jira' },
    { id: 'epic:TRL-1', kind: 'epic', label: 'Spring trail guide', key: 'TRL-1', source: 'jira' },
    { id: 'issue:TRL-2', kind: 'issue', label: 'Draft the route list', key: 'TRL-2', source: 'jira' },
    { id: 'issue:TRL-3', kind: 'issue', label: 'Photograph the trailheads', key: 'TRL-3', source: 'jira' },
    { id: 'issue:TRL-4', kind: 'issue', label: 'Print proof', key: 'TRL-4', source: 'jira' },
    { id: 'doc:trail-notes', kind: 'doc', label: 'Trail guide notes', source: 'confluence' },
  ];
  const edge = (type: GraphEdge['type'], from: string, to: string | null, source: GraphEdge['source']): GraphEdge => ({
    id: makeEdgeId(type, from, to),
    type,
    from,
    to,
    source,
  });
  const edges: GraphEdge[] = [
    edge('child_of', 'issue:TRL-2', 'epic:TRL-1', 'jira'),
    edge('child_of', 'issue:TRL-3', 'epic:TRL-1', 'jira'),
    edge('child_of', 'issue:TRL-4', 'epic:TRL-1', 'jira'),
    edge('assigned_to', 'issue:TRL-2', 'person:sam-otieno', 'jira'),
    edge('assigned_to', 'issue:TRL-3', 'person:nora-lindqvist', 'jira'),
    edge('blocks', 'issue:TRL-2', 'issue:TRL-4', 'jira'),
    edge('documents', 'doc:trail-notes', 'epic:TRL-1', 'confluence'),
    edge('contributed_to', 'person:sam-otieno', 'doc:trail-notes', 'teamwork-graph'),
    // A null owner, as the Teamwork Graph Preview can return for app-created pages.
    edge('owned_by', 'doc:trail-notes', null, 'teamwork-graph'),
  ];
  return { schemaVersion: 1, referenceDate, name: 'Sample: a nearly empty site', nodes, edges };
}
