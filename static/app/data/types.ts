/**
 * The data-source seam. The UI talks to `BlastRadiusData` and nothing else:
 * it never imports `@forge/bridge` and never touches `localStorage` directly.
 *
 * Two implementations: `local.ts` (demo org built in the browser) and
 * `forge.ts` (resolver calls through the Forge bridge). The wire contract of
 * the Forge one is written down in CONTRACT.md; the request and response types
 * here are that contract.
 *
 * The simulation never crosses this seam. It always runs in the browser on the
 * graph that `loadGraph` returned.
 */

import type { DemoPreset } from '../../../src/data/demo-org';
import type {
  DataSource,
  Metrics,
  MetricsBarRow,
  NodeId,
  OrgGraph,
  Shock,
} from '../../../src/engine';

export type Surface = 'studio' | 'issue-panel' | 'macro';

/**
 * What the user is looking at.
 *  - `live`         data read from this Atlassian site
 *  - `demo-seeded`  the Quillpond demo org, created on this site by "Seed Demo Org" (real Jira and Confluence items tagged blastradius-demo)
 *  - `demo-local`   the Quillpond demo org built in the browser; nothing exists on any site
 *  - `fallback`     live data could not be loaded, so the built-in demo org is shown instead
 */
export type GraphOrigin = 'live' | 'demo-seeded' | 'demo-local' | 'fallback';

export type TeamworkGraphStatus = 'ok' | 'partial' | 'empty' | 'unavailable' | 'not-requested';

export interface GraphProvenance {
  origin: GraphOrigin;
  /** Which path the read took. `resolver+bridge` when the bridge added Teamwork Graph data on top. */
  readVia: 'local' | 'resolver' | 'resolver+bridge';
  /** ISO date-time of the read. */
  fetchedAt: string;
  teamworkGraph: TeamworkGraphStatus;
  /** Plain-English caveats to show the user (a query that returned nothing, a scope that is off, a fallback that was taken). */
  notes: string[];
  /** true when part of the graph could not be read. */
  partial: boolean;
}

/**
 * A Teamwork Graph read the backend hands to the browser instead of doing it
 * itself. Optional: the backend normally does every read and omits this.
 *
 *  - `person-teams`       atlassianUserInTeams(userId)        -> team nodes + member_of edges from `subjectNodeId`
 *  - `page-contributors`  confluencePageContributors(id)      -> contributed_to edges into `subjectNodeId`
 *  - `workitem-goals`     jiraWorkItemGoals(id)               -> goal nodes + supports edges from `subjectNodeId`
 */
export interface BridgeGraphRequest {
  id: string;
  map: 'person-teams' | 'page-contributors' | 'workitem-goals';
  /** The graph node the result attaches to. */
  subjectNodeId: NodeId;
  /** A complete GraphQL document whose operation is named `blastradius_<something>`. */
  query: string;
  variables: Record<string, unknown>;
}

export interface GraphEnvelope {
  graph: OrgGraph;
  provenance: GraphProvenance;
  /** Demo scenarios translated to the node ids of this graph (from the Forge backend when seeded). */
  presets?: DemoPreset[] | null;
  /** Teamwork Graph reads left for the bridge (`requestTeamworkGraph`). */
  bridgeRequests?: BridgeGraphRequest[] | null;
}

export interface GraphScope {
  projectKey?: string | null;
  issueKey?: string | null;
  contentId?: string | null;
}

export interface AppContext {
  mode: 'forge' | 'local';
  surface: Surface;
  projectKey: string | null;
  issueKey: string | null;
  /** Confluence page id, when the macro is on a page. */
  contentId: string | null;
  /** Whether Rovo chat can be opened from here. Always false locally. */
  rovoEnabled: boolean;
  /** Whether the demo org currently exists on the site (or is loaded, locally). */
  demoSeeded: boolean;
  /** "Today" as YYYY-MM-DD in the user's time zone. */
  today: string;
  /** IANA time zone, when the host gives one. */
  timeZone: string | null;
}

// ---------------------------------------------------------------------------
// Scenarios
// ---------------------------------------------------------------------------

export interface ScenarioSummary {
  baseline: Metrics;
  shocked: Metrics;
  /** Healed metrics for the approved actions; null when no plan was looked at. */
  healed: Metrics | null;
}

export interface ScenarioInput {
  name: string;
  shocks: Shock[];
  /** Ids of the rescue-plan actions the user approved; null when no plan was looked at. */
  approvedActionIds: string[] | null;
  /** The engine's numbers at save time, kept so a list can be shown without re-running anything. */
  summary: ScenarioSummary;
  referenceDate: string;
  graphName: string | null;
  origin: GraphOrigin;
  projectKey: string | null;
}

export interface SavedScenario extends ScenarioInput {
  id: string;
  /** ISO date-time. */
  createdAt: string;
}

// ---------------------------------------------------------------------------
// Demo data
// ---------------------------------------------------------------------------

export interface SeedResult {
  /** The label on everything that was created. */
  label: string;
  created: { issues: number; pages: number; links: number };
  /** true when nothing was written anywhere (local preview). */
  simulated: boolean;
  message: string;
}

export interface ResetResult {
  label: string;
  removed: { issues: number; pages: number };
  simulated: boolean;
  message: string;
}

// ---------------------------------------------------------------------------
// Write-backs
// ---------------------------------------------------------------------------

export interface ReassignItem {
  actionId: string;
  kind: 'reassign' | 'split';
  issueId: NodeId;
  issueKey: string | null;
  issueTitle: string;
  /** 'assignee' moves the work; 'owner' only moves accountability for an epic. Always 'assignee' for a split. */
  role: 'assignee' | 'owner';
  fromPersonId: NodeId | null;
  fromPersonName: string | null;
  /** For a reassignment: one entry. For a split: one entry per part; the first keeps the original issue. */
  to: Array<{ personId: NodeId; personName: string; effortDays: number; title: string }>;
  /** The structured context comment the engine wrote for the issue. */
  comment: string;
}

export interface DocHandoffItem {
  actionId: string;
  docId: NodeId;
  docTitle: string;
  fromPersonId: NodeId | null;
  toPersonId: NodeId;
  toPersonName: string;
  note: string;
}

export interface HandoverTaskItem {
  actionId: string;
  title: string;
  description: string;
  linkedIssueId: NodeId;
  linkedIssueKey: string | null;
  assigneeId: NodeId;
  assigneeName: string;
  estimateDays: number;
  labels: string[];
}

export interface RecoveryBrief {
  title: string;
  scenarioName: string;
  /** ISO date-time. */
  generatedAt: string;
  referenceDate: string;
  graphName: string | null;
  origin: GraphOrigin;
  /** One sentence per shock. */
  shocks: string[];
  /** Before / Shocked / Healed rows, straight from the engine's `metricsBar`. */
  metrics: MetricsBarRow[];
  goals: Array<{
    goalId: NodeId;
    name: string;
    key: string | null;
    targetDate: string | null;
    confidence: { baseline: number; shocked: number; healed: number };
    projectedFinish: { baseline: string; shocked: string; healed: string };
    slipDays: { baseline: number; shocked: number; healed: number };
  }>;
  ownership: Array<{
    actionId: string;
    item: string;
    key: string | null;
    change: string;
    from: string | null;
    to: string;
    rationale: string;
  }>;
  decisionLog: Array<{ actionId: string; summary: string; decision: 'approved' | 'declined' }>;
  unresolved: Array<{ item: string; reason: string }>;
  notes: string[];
  /** The 3 longest causal chains, as sentences. */
  topCascades: string[][];
}

export interface ApplyResultItem {
  actionId: string | null;
  title: string;
  status: 'done' | 'skipped' | 'failed';
  detail: string | null;
  /** Link to the changed or created item, when there is one. */
  url: string | null;
  key: string | null;
}

export interface ApplyResult {
  ok: boolean;
  /** true when nothing was written anywhere (local preview). */
  simulated: boolean;
  summary: string;
  items: ApplyResultItem[];
}

export type ApplyKind = 'reassign' | 'handover' | 'brief';

// ---------------------------------------------------------------------------
// @Rebalance
// ---------------------------------------------------------------------------

export interface RebalanceAsk {
  /** The prompt prefilled in Rovo chat. */
  prompt: string;
}

export type RebalanceOutcome =
  /** Rovo chat was opened with the prompt (Forge). */
  | { kind: 'rovo-opened' }
  /** There is no Rovo here; the UI shows its clearly labelled local simulation instead. */
  | { kind: 'local-simulation' }
  /** Rovo is not enabled on this site, or the chat could not be opened. */
  | { kind: 'unavailable'; reason: string };

export interface ApplyPlanContext {
  shocks: Shock[];
  scenarioName: string;
  approvedActionIds: string[];
}

// ---------------------------------------------------------------------------
// The interface
// ---------------------------------------------------------------------------

export interface BlastRadiusData {
  readonly mode: 'forge' | 'local';
  /** Follow the host theme (Forge) or the stored / system preference (local). Never throws. */
  initTheme(): Promise<void>;
  getContext(surface: Surface): Promise<AppContext>;
  loadGraph(scope: GraphScope, options?: { refresh?: boolean }): Promise<GraphEnvelope>;
  listScenarios(scope: GraphScope): Promise<SavedScenario[]>;
  saveScenario(input: ScenarioInput): Promise<SavedScenario>;
  deleteScenario(id: string): Promise<void>;
  seedDemoOrg(scope: GraphScope, referenceDate: string): Promise<SeedResult>;
  resetDemoData(scope: GraphScope): Promise<ResetResult>;
  applyReassignments(scope: GraphScope, items: ReassignItem[], docHandoffs: DocHandoffItem[], planContext?: ApplyPlanContext): Promise<ApplyResult>;
  createHandoverTasks(scope: GraphScope, items: HandoverTaskItem[], planContext?: ApplyPlanContext): Promise<ApplyResult>;
  publishRecoveryBrief(scope: GraphScope, brief: RecoveryBrief, planContext?: ApplyPlanContext): Promise<ApplyResult>;
  askRebalance(ask: RebalanceAsk): Promise<RebalanceOutcome>;
  /** Open the Studio from the issue panel or the macro. Resolves false when it cannot navigate. */
  openStudio(scope: GraphScope, focusNodeId?: NodeId | null): Promise<boolean>;
}

export type { DataSource };
