/**
 * Pure helpers that turn what a person (or the Rovo model) typed into graph
 * ids and engine shocks. Inputs from Rovo are LLM-extracted and may be wrong,
 * so nothing here guesses: an unclear target comes back as `ambiguous` or
 * `not_found` with the options to offer.
 */

import type { GraphNode, OrgGraph, Shock } from '../engine/types';
import type { PersonRef } from './ingest/types';

export type Resolution<T> = { status: 'ok'; value: T } | { status: 'ambiguous'; options: string[] } | { status: 'not_found'; options: string[] };

const norm = (value: unknown): string =>
  String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');

function pick<T>(target: string, items: T[], names: (item: T) => string[], show: (item: T) => string): Resolution<T> {
  const wanted = norm(target);
  const options = items.map(show).slice(0, 12);
  if (!wanted) return { status: 'not_found', options };
  for (const test of [(n: string) => n === wanted, (n: string) => n.startsWith(wanted), (n: string) => n.includes(wanted)]) {
    const hits = items.filter((item) => names(item).some((name) => name.length > 0 && test(norm(name))));
    if (hits.length === 1) return { status: 'ok', value: hits[0] as T };
    if (hits.length > 1) return { status: 'ambiguous', options: hits.map(show).slice(0, 12) };
  }
  return { status: 'not_found', options };
}

/** A person by display name, account id, node id or (in the practice org) the persona they play. */
export function resolvePerson(people: PersonRef[], personaNames: Record<string, string>, target: string): Resolution<PersonRef> {
  return pick(
    target,
    people,
    (p) => [p.name, p.accountId ?? '', p.nodeId, p.personaKey ? (personaNames[p.personaKey] ?? '') : ''],
    (p) => (p.personaKey && personaNames[p.personaKey] && personaNames[p.personaKey] !== p.name ? `${p.name} (plays ${personaNames[p.personaKey]})` : p.name),
  );
}

/** An epic or work item by key (`MC-12`), node id or part of its summary. */
export function resolveWork(graph: OrgGraph, target: string): Resolution<GraphNode> {
  const work = graph.nodes.filter((node) => node.kind === 'epic' || node.kind === 'issue');
  const wanted = norm(target);
  const byKey = work.filter((node) => norm(node.key) === wanted || norm(node.id) === wanted);
  if (byKey.length === 1) return { status: 'ok', value: byKey[0] as GraphNode };
  return pick(
    target,
    work,
    (node) => [node.label],
    (node) => `${node.key ?? node.id} ${node.label}`,
  );
}

export function resolveTeam(graph: OrgGraph, target: string): Resolution<GraphNode> {
  const teams = graph.nodes.filter((node) => node.kind === 'team');
  return pick(
    target.replace(/\bteam\b/gi, ' ').trim() || target,
    teams,
    (node) => [node.label, node.label.replace(/\bteam\b/gi, ' '), node.id],
    (node) => node.label,
  );
}

export function toNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return Number(value);
  return null;
}

export type ShockRequest = { shockType: string; target: string; magnitude: number | null };
export type ShockResolution = { status: 'ok'; shock: Shock; text: string } | { status: 'unclear'; message: string; options: string[] };

/**
 * `remove_person`  magnitude = days unavailable (empty = gone for good)
 * `slip_milestone` magnitude = weeks of delay, 1 / 2 / 4 (default 2)
 * `cut_capacity`   magnitude = percent lost, 25 / 50 / 75 (default 50)
 */
export function resolveShock(graph: OrgGraph, people: PersonRef[], personaNames: Record<string, string>, request: ShockRequest): ShockResolution {
  const type = norm(request.shockType).replace(/[\s-]+/g, '_');
  if (type === 'remove_person' || type === 'person_unavailable' || type === 'remove') {
    const who = resolvePerson(people, personaNames, request.target);
    if (who.status === 'ok') {
      const days = request.magnitude && request.magnitude > 0 ? Math.min(260, Math.round(request.magnitude)) : null;
      return {
        status: 'ok',
        shock: { type: 'remove_person', personId: who.value.nodeId, ...(days ? { outOfOfficeDays: days } : {}) },
        text: days ? `${who.value.name} is unavailable for ${days} working days` : `${who.value.name} leaves`,
      };
    }
    return {
      status: 'unclear',
      message: who.status === 'ambiguous' ? `"${request.target}" matches more than one person. Which one?` : `Nobody called "${request.target}" has work in this project.`,
      options: who.options,
    };
  }
  if (type === 'slip_milestone' || type === 'slip' || type === 'slip_epic') {
    const item = resolveWork(graph, request.target);
    if (item.status === 'ok') {
      const weeks = request.magnitude && request.magnitude > 0 ? Math.min(26, request.magnitude) : 2;
      const businessDays = Math.max(1, Math.round(weeks * 5));
      return { status: 'ok', shock: { type: 'slip', nodeId: item.value.id, businessDays }, text: `${item.value.key ?? ''} "${item.value.label}" slips ${businessDays} working days`.trim() };
    }
    return {
      status: 'unclear',
      message: item.status === 'ambiguous' ? `"${request.target}" matches more than one work item. Which one?` : `No work item "${request.target}" is in this project's graph. Use a key such as ${graph.nodes.find((n) => n.kind === 'epic')?.key ?? 'ABC-1'}.`,
      options: item.options,
    };
  }
  if (type === 'cut_capacity' || type === 'capacity_cut' || type === 'cut') {
    const team = resolveTeam(graph, request.target);
    if (team.status === 'ok') {
      const percent = request.magnitude && request.magnitude > 0 ? Math.min(95, Math.round(request.magnitude)) : 50;
      return { status: 'ok', shock: { type: 'cut_capacity', teamId: team.value.id, percent }, text: `${team.value.label} loses ${percent}% of its capacity` };
    }
    return {
      status: 'unclear',
      message: team.status === 'ambiguous' ? `"${request.target}" matches more than one team. Which one?` : `No team called "${request.target}" is known for this project.`,
      options: team.options,
    };
  }
  return { status: 'unclear', message: `Unknown shock type "${request.shockType}".`, options: ['remove_person', 'slip_milestone', 'cut_capacity'] };
}
