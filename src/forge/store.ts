/**
 * Forge KVS records. Keys use only letters, digits, ':' '.' '_' '-' (the store
 * rejects anything else). Values stay far below the 240 KB value limit.
 *
 *   seed:<PROJECT>      SeedState      what the practice-data seeder created, for Reset
 *   scenario:<id>       ScenarioRecord a saved scenario (shocks + headline numbers)
 *   plan:<id>           PlanRecord     a rescue plan waiting to be applied, with per-item results
 *   settings            Settings       app-wide choices (default Confluence space)
 *   last:<accountId>    LastContext    the project a user last opened (default for Rovo actions)
 *   twg:<PROJECT>       cached Teamwork Graph enrichment
 */

import { kvs, WhereConditions } from '@forge/kvs';
import type { Metrics, PlanAction, RescuePlan, Shock } from '../engine/types';
import type { Enrichment, SeedOverlay } from './ingest/types';

export interface SeedState extends SeedOverlay {
  version: 1;
  status: 'seeding' | 'ready';
  projectKey: string;
  spaceId: string | null;
  spaceKey: string | null;
  referenceDate: string;
  seededAt: string;
  seededBy: string;
  /** demo key -> Jira issue, in creation order. */
  created: Record<string, { id: string; key: string }>;
  /** demo key -> Confluence page id. */
  createdPages: Record<string, string>;
  /** "<blockerDemoKey>|<blockedDemoKey>" for every issue link already made. */
  linksDone: string[];
  transitionsDone: boolean;
  /** Items later created on top of the practice org by write-backs (handover tasks, briefs). Reset removes them too. */
  extraIssues: Array<{ id: string; key: string }>;
  extraPages: string[];
  warnings: string[];
}

export interface ScenarioRecord {
  id: string;
  name: string;
  projectKey: string;
  shocks: Shock[];
  createdBy: string;
  createdAt: string;
  /** Ids of rescue-plan actions approved when saved from the Studio; null if no plan was evaluated. */
  approvedActionIds?: string[] | null;
  /** Headline numbers at the time it was saved; the scenario itself is re-run on fresh data. */
  summary?: { baseline: Metrics; shocked: Metrics; healed?: Metrics | null } | null;
  referenceDate?: string | null;
  graphName?: string | null;
  graphOrigin?: string | null;
  origin: 'studio' | 'rovo';
}

export interface ItemResult {
  ok: boolean;
  /** 'done' | 'already_done' | 'skipped' | 'failed' */
  outcome: 'done' | 'already_done' | 'skipped' | 'failed';
  detail: string;
  key?: string | null;
  url?: string | null;
  at: string;
}

export interface PlanRecord {
  id: string;
  title: string;
  projectKey: string;
  scenarioId: string | null;
  shocks: Shock[];
  createdBy: string;
  createdAt: string;
  /** true when the plan was computed on the practice org; what it creates is tagged for Reset. */
  demo: boolean;
  actions: PlanAction[];
  unresolved: RescuePlan['unresolved'];
  notes: string[];
  metrics: RescuePlan['metrics'];
  recovery: RescuePlan['recovery'];
  /** Display data for every node an action mentions, frozen at plan time. */
  names: Record<string, { label: string; key: string | null; url: string | null; accountId: string | null }>;
  results: {
    reassign: Record<string, ItemResult>;
    handover: Record<string, ItemResult>;
    brief: (ItemResult & { pageId?: string | null }) | null;
  };
  log: Array<{ at: string; by: string; event: string }>;
}

export interface Settings {
  spaceKey?: string | null;
}

export interface LastContext {
  projectKey: string;
  at: string;
}

export const newId = (prefix: string): string => `${prefix}_${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
const safeKey = (value: string): string => value.replace(/[^a-zA-Z0-9:._-]/g, '_');

async function get<T>(key: string): Promise<T | null> {
  try {
    const value = await kvs.get<T>(key);
    return value === undefined || value === null ? null : value;
  } catch (error) {
    console.warn(`kvs.get ${key} failed: ${String(error)}`);
    return null;
  }
}

async function set(key: string, value: unknown): Promise<boolean> {
  try {
    await kvs.set(key, value);
    return true;
  } catch (error) {
    console.warn(`kvs.set ${key} failed: ${String(error)}`);
    return false;
  }
}

async function remove(key: string): Promise<boolean> {
  try {
    await kvs.delete(key);
    return true;
  } catch (error) {
    console.warn(`kvs.delete ${key} failed: ${String(error)}`);
    return false;
  }
}

async function list<T>(prefix: string, limit = 100): Promise<Array<{ key: string; value: T }>> {
  const out: Array<{ key: string; value: T }> = [];
  try {
    let cursor: string | undefined;
    do {
      let query = kvs.query().where('key', WhereConditions.beginsWith(prefix)).limit(Math.min(100, limit - out.length));
      if (cursor) query = query.cursor(cursor);
      const page = await query.getMany<T>();
      for (const row of page.results) out.push({ key: row.key, value: row.value });
      cursor = page.nextCursor;
    } while (cursor && out.length < limit);
  } catch (error) {
    console.warn(`kvs.query ${prefix} failed: ${String(error)}`);
  }
  return out;
}

export const store = {
  getSeed: (projectKey: string) => get<SeedState>(`seed:${safeKey(projectKey)}`),
  setSeed: (state: SeedState) => set(`seed:${safeKey(state.projectKey)}`, state),
  deleteSeed: (projectKey: string) => remove(`seed:${safeKey(projectKey)}`),
  listSeeds: () => list<SeedState>('seed:', 50),

  getScenario: (id: string) => get<ScenarioRecord>(`scenario:${safeKey(id)}`),
  setScenario: (record: ScenarioRecord) => set(`scenario:${safeKey(record.id)}`, record),
  deleteScenario: (id: string) => remove(`scenario:${safeKey(id)}`),
  listScenarios: async (): Promise<ScenarioRecord[]> => (await list<ScenarioRecord>('scenario:', 200)).map((row) => row.value),

  getPlan: (id: string) => get<PlanRecord>(`plan:${safeKey(id)}`),
  setPlan: (record: PlanRecord) => set(`plan:${safeKey(record.id)}`, record),
  deletePlan: (id: string) => remove(`plan:${safeKey(id)}`),

  getSettings: async (): Promise<Settings> => (await get<Settings>('settings')) ?? {},
  setSettings: (settings: Settings) => set('settings', settings),

  getLast: (accountId: string) => get<LastContext>(`last:${safeKey(accountId)}`),
  setLast: (accountId: string, projectKey: string) => set(`last:${safeKey(accountId)}`, { projectKey, at: new Date().toISOString() } satisfies LastContext),

  getGraphCache: (projectKey: string) => get<{ at: string; enrichment: Enrichment }>(`twg:${safeKey(projectKey)}`),
  setGraphCache: (projectKey: string, enrichment: Enrichment) => set(`twg:${safeKey(projectKey)}`, { at: new Date().toISOString(), enrichment }),
};
