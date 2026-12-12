/**
 * Local data source: the Quillpond demo org built in the browser.
 *
 * Used by `npm run dev`, by the Playwright tests, and inside Forge as the
 * fallback when live data cannot be loaded. Nothing here leaves the browser:
 * scenarios live in `localStorage`, and the three write-backs return a
 * simulated result that says plainly that nothing was written.
 *
 * URL parameters (local preview only):
 *   ?graph=demo|empty|sparse   which graph to start from (default: demo)
 *   ?ref=YYYY-MM-DD            "today" for the demo org (default: the real date)
 *   ?issue=QMK-3               the issue the issue panel is "on"
 *   ?fail=load                 make the first graph load fail, to see the error state
 *   ?theme=light|dark
 */

import { buildDemoOrg, DEMO_LABEL } from '../../../src/data/demo-org';
import { todayIso } from './detect';
import { emptyOrg, sparseOrg } from './fixtures';
import { applyLocalTheme } from '../design/theme';
import type {
  AppContext,
  ApplyResult,
  BlastRadiusData,
  DocHandoffItem,
  GraphEnvelope,
  GraphOrigin,
  GraphScope,
  HandoverTaskItem,
  ReassignItem,
  RebalanceOutcome,
  RecoveryBrief,
  ResetResult,
  SavedScenario,
  ScenarioInput,
  SeedResult,
  Surface,
} from './types';

const STORE_KEY = 'blastradius.local.v1';

interface LocalStore {
  graph: 'demo' | 'empty' | 'sparse';
  scenarios: SavedScenario[];
}

/** `localStorage` that never throws: a sandboxed iframe can refuse it, and then memory is used instead. */
class SafeStorage {
  private memory = new Map<string, string>();

  get(key: string): string | null {
    try {
      return globalThis.localStorage.getItem(key);
    } catch {
      return this.memory.get(key) ?? null;
    }
  }

  set(key: string, value: string): void {
    try {
      globalThis.localStorage.setItem(key, value);
    } catch {
      this.memory.set(key, value);
    }
  }
}

export interface LocalOptions {
  /** `fallback` when this source stands in for live data that could not be loaded. */
  origin?: Extract<GraphOrigin, 'demo-local' | 'fallback'>;
  /** Why the fallback was taken, shown in the banner. */
  fallbackReason?: string | null;
  search?: string;
}

function isIsoDate(value: string | null): value is string {
  return !!value && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));
}

let counter = 0;
function newId(prefix: string): string {
  counter += 1;
  return `${prefix}_${Date.now().toString(36)}${counter.toString(36)}`;
}

export class LocalData implements BlastRadiusData {
  readonly mode = 'local' as const;
  private readonly storage = new SafeStorage();
  private readonly params: URLSearchParams;
  private readonly origin: Extract<GraphOrigin, 'demo-local' | 'fallback'>;
  private readonly fallbackReason: string | null;
  private failNextLoad: boolean;
  private store: LocalStore;

  constructor(options: LocalOptions = {}) {
    this.origin = options.origin ?? 'demo-local';
    this.fallbackReason = options.fallbackReason ?? null;
    let search = options.search;
    if (search === undefined) {
      try {
        search = globalThis.location?.search ?? '';
      } catch {
        search = '';
      }
    }
    this.params = new URLSearchParams(this.origin === 'fallback' ? '' : search);
    this.failNextLoad = this.params.get('fail') === 'load';
    this.store = this.read();
    const requested = this.params.get('graph');
    if (requested === 'demo' || requested === 'empty' || requested === 'sparse') {
      this.store.graph = requested;
      this.write();
    }
  }

  private read(): LocalStore {
    const fresh: LocalStore = { graph: 'demo', scenarios: [] };
    // The fallback inside Forge keeps its scenarios apart from a local preview's.
    const raw = this.storage.get(this.key());
    if (!raw) return fresh;
    try {
      const parsed = JSON.parse(raw) as Partial<LocalStore> | null;
      return {
        graph: parsed?.graph === 'empty' || parsed?.graph === 'sparse' ? parsed.graph : 'demo',
        scenarios: Array.isArray(parsed?.scenarios) ? parsed.scenarios.filter((s) => s && typeof s.id === 'string') : [],
      };
    } catch {
      return fresh;
    }
  }

  private key(): string {
    return this.origin === 'fallback' ? `${STORE_KEY}.fallback` : STORE_KEY;
  }

  private write(): void {
    this.storage.set(this.key(), JSON.stringify(this.store));
  }

  private today(): string {
    const ref = this.params.get('ref');
    return isIsoDate(ref) ? ref : todayIso();
  }

  async initTheme(): Promise<void> {
    // Inside Forge the host owns the theme; the fallback source must not fight it.
    if (this.origin === 'fallback') return;
    applyLocalTheme(this.params.get('theme'));
  }

  async getContext(surface: Surface): Promise<AppContext> {
    return {
      mode: 'local',
      surface,
      projectKey: null,
      issueKey: surface === 'issue-panel' ? (this.params.get('issue') ?? 'QMK-3') : null,
      contentId: null,
      rovoEnabled: false,
      demoSeeded: this.store.graph === 'demo',
      today: this.today(),
      timeZone: null,
    };
  }

  async loadGraph(): Promise<GraphEnvelope> {
    if (this.failNextLoad) {
      this.failNextLoad = false;
      throw new Error('The graph could not be loaded (simulated failure from ?fail=load).');
    }
    const today = this.today();
    const which = this.store.graph;
    const graph = which === 'empty' ? emptyOrg(today) : which === 'sparse' ? sparseOrg(today) : buildDemoOrg(today);
    const notes: string[] = [];
    if (this.origin === 'fallback') {
      notes.push(
        this.fallbackReason
          ? `Live data could not be loaded (${this.fallbackReason}).`
          : 'Live data could not be loaded.',
      );
    }
    if (which === 'sparse') notes.push('A small invented sample shaped like a nearly empty site.');
    return {
      graph,
      provenance: {
        origin: this.origin,
        readVia: 'local',
        fetchedAt: new Date().toISOString(),
        teamworkGraph: 'not-requested',
        notes,
        partial: false,
      },
      bridgeRequests: null,
    };
  }

  async listScenarios(): Promise<SavedScenario[]> {
    return [...this.store.scenarios].sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
  }

  async saveScenario(input: ScenarioInput): Promise<SavedScenario> {
    const scenario: SavedScenario = { ...input, id: newId('sc'), createdAt: new Date().toISOString() };
    this.store.scenarios = [scenario, ...this.store.scenarios].slice(0, 50);
    this.write();
    return scenario;
  }

  async deleteScenario(id: string): Promise<void> {
    this.store.scenarios = this.store.scenarios.filter((s) => s.id !== id);
    this.write();
  }

  async seedDemoOrg(): Promise<SeedResult> {
    this.store.graph = 'demo';
    this.write();
    const demo = buildDemoOrg(this.today());
    const issues = demo.nodes.filter((n) => n.kind === 'issue' || n.kind === 'epic').length;
    const pages = demo.nodes.filter((n) => n.kind === 'doc').length;
    const links = demo.edges.filter((e) => e.type === 'blocks').length;
    return {
      label: DEMO_LABEL,
      created: { issues, pages, links },
      simulated: true,
      message: `Loaded the Quillpond demo org in this browser (${issues} work items, ${pages} pages). Nothing was created on any site.`,
    };
  }

  async resetDemoData(): Promise<ResetResult> {
    const demo = buildDemoOrg(this.today());
    const issues = this.store.graph === 'demo' ? demo.nodes.filter((n) => n.kind === 'issue' || n.kind === 'epic').length : 0;
    const pages = this.store.graph === 'demo' ? demo.nodes.filter((n) => n.kind === 'doc').length : 0;
    this.store.graph = 'empty';
    this.write();
    return {
      label: DEMO_LABEL,
      removed: { issues, pages },
      simulated: true,
      message: 'Removed the demo org from this browser. Nothing was deleted on any site.',
    };
  }

  async applyReassignments(_scope: GraphScope, items: ReassignItem[], docHandoffs: DocHandoffItem[]): Promise<ApplyResult> {
    const results: ApplyResult['items'] = [
      ...items.map((item) => ({
        actionId: item.actionId,
        title:
          item.kind === 'split'
            ? `${item.issueKey ?? item.issueTitle}: split between ${item.to.map((p) => p.personName).join(' and ')}`
            : item.role === 'owner'
              ? `${item.issueKey ?? item.issueTitle}: ${item.to[0]?.personName ?? 'new owner'} becomes the owner`
              : `${item.issueKey ?? item.issueTitle}: reassigned to ${item.to[0]?.personName ?? 'new assignee'}`,
        status: 'done' as const,
        detail: 'Would be changed in Jira, with the context comment.',
        url: null,
        key: item.issueKey,
      })),
      ...docHandoffs.map((doc) => ({
        actionId: doc.actionId,
        title: `${doc.docTitle}: handed to ${doc.toPersonName}`,
        status: 'done' as const,
        detail: 'Would be recorded as the new page owner in Confluence.',
        url: null,
        key: null,
      })),
    ];
    return {
      ok: true,
      simulated: true,
      summary: `Local preview: ${results.length} change${results.length === 1 ? '' : 's'} simulated. Nothing was written to Jira or Confluence.`,
      items: results,
    };
  }

  async createHandoverTasks(_scope: GraphScope, items: HandoverTaskItem[]): Promise<ApplyResult> {
    return {
      ok: true,
      simulated: true,
      summary: `Local preview: ${items.length} handover task${items.length === 1 ? '' : 's'} simulated. Nothing was created in Jira.`,
      items: items.map((item) => ({
        actionId: item.actionId,
        title: item.title,
        status: 'done' as const,
        detail: `Would be created for ${item.assigneeName}, linked to ${item.linkedIssueKey ?? 'the work item'}, estimate ${item.estimateDays}d.`,
        url: null,
        key: null,
      })),
    };
  }

  async publishRecoveryBrief(_scope: GraphScope, brief: RecoveryBrief): Promise<ApplyResult> {
    return {
      ok: true,
      simulated: true,
      summary: 'Local preview: the brief was assembled but not published. Nothing was written to Confluence.',
      items: [
        {
          actionId: null,
          title: brief.title,
          status: 'done',
          detail: `Would be published as a Confluence page: ${brief.metrics.length} metrics, ${brief.ownership.length} ownership changes, ${brief.decisionLog.length} decisions.`,
          url: null,
          key: null,
        },
      ],
    };
  }

  async askRebalance(): Promise<RebalanceOutcome> {
    return { kind: 'local-simulation' };
  }

  async openStudio(_scope: GraphScope, focusNodeId?: string | null): Promise<boolean> {
    if (this.origin === 'fallback') return false;
    try {
      const url = new URL('../studio/index.html', globalThis.location.href);
      for (const key of ['ref', 'theme', 'graph']) {
        const value = this.params.get(key);
        if (value) url.searchParams.set(key, value);
      }
      if (focusNodeId) url.searchParams.set('focus', focusNodeId);
      globalThis.location.assign(url.toString());
      return true;
    } catch {
      return false;
    }
  }
}
