/**
 * BlastRadius engine: graph model and result types.
 *
 * Everything in this file is plain, JSON-serializable data. The engine never
 * mutates a graph it is given and never needs anything beyond these shapes, so
 * the same code runs in a Forge function (Node 22) and in a browser bundle.
 *
 * SPARSE DATA DEFAULTS (applied by the engine, never written back to the graph)
 * ---------------------------------------------------------------------------
 *  - missing `status`                -> 'todo' (open work)
 *  - missing `priority`              -> 'medium'
 *  - missing `remainingEffortDays`   -> 3 days for an issue, 5 for a childless epic
 *                                       (`defaultIssueEffortDays` / `defaultEpicEffortDays`);
 *                                       a `done` item always has 0 remaining effort
 *  - missing `capacityDaysPerWeek`   -> 5
 *  - missing `baseLoadDaysPerWeek`   -> 0
 *  - missing `active`                -> true
 *  - missing assignee / owner        -> the item is "unowned": it is treated exactly
 *                                       like an orphaned item (see schedule.ts)
 *  - missing goal `targetDate` /     -> the baseline projection is used as the
 *    work `dueDate`                     commitment, so slip is measured against "what
 *                                       would have happened without the shocks"
 *  - missing contribution `weight`   -> 1; missing `lastActivity` -> counts as active
 *  - missing doc dates               -> the doc can never be flagged as divergent
 *  - edge with a null / unknown / wrong-kind endpoint -> ignored (reported in `warnings`)
 *  - cycles in `blocks`              -> broken deterministically (reported in `warnings`)
 *  - invalid `referenceDate`         -> DEFAULT_REFERENCE_DATE (reported in `warnings`)
 */

export type NodeId = string;
export type EdgeId = string;
/** ISO-8601 calendar date `YYYY-MM-DD`. Date-times are accepted; only the date part is used. */
export type IsoDate = string;

/** Provenance of a node or edge, used by the UI for data-source badges. */
export type DataSource = 'teamwork-graph' | 'jira' | 'confluence' | 'demo';

export type NodeKind = 'person' | 'team' | 'epic' | 'issue' | 'doc' | 'goal';
export type WorkStatus = 'todo' | 'in_progress' | 'blocked' | 'done';
export type Priority = 'low' | 'medium' | 'high' | 'critical';

interface NodeBase {
  id: NodeId;
  /** Human-readable name (person name, issue summary, page title...). */
  label: string;
  source: DataSource;
  /** Product key when there is one (Jira issue key, Confluence page id, goal key). */
  key?: string | null;
  url?: string | null;
  /** Set on nodes a rescue plan creates (the second half of a split task). */
  derivedFrom?: NodeId | null;
}

export interface PersonNode extends NodeBase {
  kind: 'person';
  role?: string | null;
  /** Working days per week available in total. Default 5. */
  capacityDaysPerWeek?: number | null;
  /**
   * Current load, in days per week, that is NOT modelled as work items in this
   * graph (meetings, business-as-usual, other projects). Default 0. The load
   * coming from the graph's own work items is derived, see `PersonWorkload`.
   */
  baseLoadDaysPerWeek?: number | null;
  /** false = deactivated / already left. Default true. */
  active?: boolean | null;
}

export interface TeamNode extends NodeBase {
  kind: 'team';
}

interface WorkAttributes {
  status?: WorkStatus | null;
  /** When work on it started (epics: used by silent-divergence detection). */
  startDate?: IsoDate | null;
  dueDate?: IsoDate | null;
  /** Remaining effort in working days at full focus. */
  remainingEffortDays?: number | null;
  priority?: Priority | null;
  projectKey?: string | null;
  component?: string | null;
}

export interface EpicNode extends NodeBase, WorkAttributes {
  kind: 'epic';
}

export interface IssueNode extends NodeBase, WorkAttributes {
  kind: 'issue';
}

export type DocType = 'plan' | 'decision' | 'spec' | 'review' | 'guideline' | 'runbook' | 'other';

export interface DocNode extends NodeBase {
  kind: 'doc';
  docType?: DocType | null;
  /** Last time the page content changed. */
  lastModified?: IsoDate | null;
  /** Last time the doc owner or the owner of the linked epic reviewed the page. */
  lastOwnerReview?: IsoDate | null;
  /** Criticality of the document. Default 'medium'. */
  priority?: Priority | null;
  spaceKey?: string | null;
}

export interface GoalNode extends NodeBase {
  kind: 'goal';
  targetDate?: IsoDate | null;
  priority?: Priority | null;
  status?: WorkStatus | null;
}

export type WorkNode = EpicNode | IssueNode;
export type GraphNode = PersonNode | TeamNode | EpicNode | IssueNode | DocNode | GoalNode;

/**
 * Edge types and their direction (`from` -> `to`):
 *
 *  member_of       person -> team
 *  assigned_to     epic|issue -> person          (who is doing the work)
 *  owned_by        epic|issue|doc|goal -> person (who is accountable for it)
 *  contributed_to  person -> doc|epic|issue      (weight + last activity)
 *  child_of        issue -> epic
 *  blocks          epic|issue -> epic|issue      (`to` cannot start before `from` is finished)
 *  documents       doc -> epic|issue
 *  supports        epic -> goal
 *  owned_by_team   epic|issue|doc|goal -> team
 */
export type EdgeType =
  | 'member_of'
  | 'assigned_to'
  | 'owned_by'
  | 'contributed_to'
  | 'child_of'
  | 'blocks'
  | 'documents'
  | 'supports'
  | 'owned_by_team';

export interface GraphEdge {
  id: EdgeId;
  type: EdgeType;
  from: NodeId;
  /**
   * `null` is tolerated: the Teamwork Graph Preview can resolve an owner
   * relationship to a null node. Such edges are ignored by the engine.
   */
  to: NodeId | null;
  source: DataSource;
  /** `contributed_to` only: relative amount of contribution (edits, comments, commits). Default 1. */
  weight?: number | null;
  /** `contributed_to` only: last time this person touched the target. */
  lastActivity?: IsoDate | null;
}

export interface OrgGraph {
  schemaVersion: 1;
  /** "Today" for every calculation. All projections are business days from this date. */
  referenceDate: IsoDate;
  name?: string | null;
  nodes: GraphNode[];
  edges: GraphEdge[];
}

// ---------------------------------------------------------------------------
// Parameters
// ---------------------------------------------------------------------------

export interface ConfidenceWeights {
  schedule: number;
  flow: number;
  resilience: number;
  docs: number;
  alignment: number;
}

/** Every tunable assumption of the engine, with its default in `DEFAULT_PARAMS` (graph.ts). */
export interface EngineParams {
  defaultCapacityDaysPerWeek: number;
  defaultIssueEffortDays: number;
  defaultEpicEffortDays: number;
  /** Window (business days) used to express queued effort as a weekly load. */
  planningHorizonDays: number;
  /** Floor on a person's velocity (effort-days per business day), so a fully booked person still crawls. */
  minVelocity: number;
  /** Business days an unowned item waits before somebody picks it up, when nobody intervenes. */
  orphanPickupDelayDays: number;
  /** Effort multiplier for an owner with no context at all. */
  coldRampUpFactor: number;
  /** Effort multiplier for the best possible backup (taking over work always costs something). */
  minRampUpFactor: number;
  /** Delay applied to an item flagged `blocked` whose blocker is not in the graph. */
  externalBlockDelayDays: number;
  /** A contribution older than this many calendar days no longer counts as active knowledge. */
  contributorActiveWindowDays: number;
  /** Knowledge points an accountable owner gets on what they own. */
  ownerContributionWeight: number;
  /** Knowledge points an assignee gets per open item on its epic. */
  assigneeContributionWeight: number;
  /** Bus factor = people who must leave before more than this share of knowledge is gone. */
  busFactorThreshold: number;
  /** Projected-duration / available-time ratio up to which the schedule component is 1. */
  scheduleBufferKnee: number;
  /** Ratio at which the schedule component reaches 0. */
  scheduleZeroAt: number;
  confidenceWeights: ConfidenceWeights;
  /** Hops beyond this are folded into the last wave. */
  maxWaves: number;
}

export interface MonteCarloOptions {
  /** Number of sampled runs. Default 500. */
  runs?: number;
  /** Seed for the PRNG. Same seed, same graph, same shocks => identical output. Default 1. */
  seed?: number | string;
}

/** Business-day offset (from the reference date) each deliverable is committed to. */
export type Commitments = Record<NodeId, number>;

export interface SimulateOptions {
  params?: Partial<Omit<EngineParams, 'confidenceWeights'>> & { confidenceWeights?: Partial<ConfidenceWeights> };
  /** Omit or `false` for deterministic mode only. */
  monteCarlo?: MonteCarloOptions | false | null;
  /**
   * Pin the commitments instead of deriving them from this graph's own baseline.
   * Used to score a healed graph against the ORIGINAL plan.
   */
  commitments?: Commitments | null;
}

// ---------------------------------------------------------------------------
// Shocks
// ---------------------------------------------------------------------------

export interface RemovePersonShock {
  type: 'remove_person';
  personId: NodeId;
  /** Omit (or <= 0) for "gone for good"; a positive number means out of office for that many business days. */
  outOfOfficeDays?: number | null;
}

export interface SlipShock {
  type: 'slip';
  /** An epic or an issue (a milestone is an issue). */
  nodeId: NodeId;
  /** Business days of slip. UI presets: 5, 10, 20 (see `SLIP_PRESETS`). */
  businessDays: number;
}

export interface CutCapacityShock {
  type: 'cut_capacity';
  teamId: NodeId;
  /** Percent of capacity removed, 0-95. UI presets: 25, 50, 75 (see `CAPACITY_CUT_PRESETS`). */
  percent: number;
}

export type Shock = RemovePersonShock | SlipShock | CutCapacityShock;

// ---------------------------------------------------------------------------
// Fragility
// ---------------------------------------------------------------------------

export interface KnowledgeHolder {
  personId: NodeId;
  /** Share of the unit's knowledge points held by this person, 0-1, relative to what was known before any shock. */
  share: number;
  points: number;
}

export interface BusFactorEntry {
  nodeId: NodeId;
  kind: 'epic' | 'doc' | 'goal';
  /** Departures until most of the knowledge is gone. 0 = nobody left who knows it, 1 = single point of failure. */
  busFactor: number;
  /** The people still there, largest share first. */
  holders: KnowledgeHolder[];
}

export interface SpofHolding {
  nodeId: NodeId;
  kind: 'epic' | 'doc' | 'goal';
  share: number;
  /** true when this person is the only active holder at all. */
  sole: boolean;
  reason: string;
}

export interface Spof {
  personId: NodeId;
  /** What would lose more than half of its knowledge if this person left. */
  holds: SpofHolding[];
  /** Sum of the priority weights (low 1 ... critical 4) of everything held. */
  criticality: number;
}

export interface Divergence {
  docId: NodeId;
  /** The epic or issue the doc documents. */
  workId: NodeId;
  /** The epic whose start date the modification was compared with. */
  epicId: NodeId | null;
  modifiedAt: IsoDate;
  reviewedAt: IsoDate | null;
  startedAt: IsoDate | null;
  reason: string;
}

export interface PersonWorkload {
  personId: NodeId;
  /** false when removed by a shock or inactive in the data. */
  available: boolean;
  /** Capacity after capacity cuts and out-of-office time, days per week over the planning horizon. */
  capacityDaysPerWeek: number;
  baseLoadDaysPerWeek: number;
  /** Remaining effort of the open items assigned to this person. */
  assignedEffortDays: number;
  /** baseLoad + assignedEffort spread over the planning horizon. */
  loadDaysPerWeek: number;
  headroomDaysPerWeek: number;
  /** Effort-days this person can still absorb inside the planning horizon (never negative). */
  headroomEffortDays: number;
  /** load / capacity. Above 1 = overloaded. Capped at 9.99. */
  utilization: number;
}

export interface ConfidenceComponent {
  /** 0-1, 1 = healthy. */
  value: number;
  weight: number;
  /** value * weight * 100: the points this component contributes to the score. */
  points: number;
  detail: string;
}

export interface ConfidenceBreakdown {
  /** Ship Confidence, integer 0-100. */
  score: number;
  /** The same score before rounding. */
  raw: number;
  components: {
    schedule: ConfidenceComponent;
    flow: ConfidenceComponent;
    resilience: ConfidenceComponent;
    docs: ConfidenceComponent;
    alignment: ConfidenceComponent;
  };
}

export interface GoalOutlook {
  goalId: NodeId;
  targetDate: IsoDate | null;
  /** Business-day offset of the commitment (target date, or baseline projection when there is none). */
  commitmentDay: number;
  projectedFinishDay: number;
  projectedFinishDate: IsoDate;
  /** Business days past the commitment, 0 when on time. */
  slipDays: number;
  confidence: ConfidenceBreakdown;
}

export interface NodeSchedule {
  /** Business days from the reference date. */
  startDay: number;
  finishDay: number;
  finishDate: IsoDate;
  /** Business days past the node's own due/target date; null when it has none. */
  lateDays: number | null;
}

export interface Metrics {
  /** Overall Ship Confidence 0-100 (priority-weighted mean of the goals). */
  shipConfidence: number;
  /**
   * Open work items flagged blocked or waiting, directly or transitively, on a stuck item
   * (one that is orphaned, stalled, slipped or itself blocked). The parts of a split task count once.
   */
  blockedItems: number;
  /** Open work items with no active assignee. The parts of a split task count once. */
  orphanedItems: number;
  /** Docs with zero remaining active contributors. */
  orphanedDocs: number;
  /** Worst slip past a commitment across the deliverables, business days. */
  projectedSlipDays: number;
  /** Open epics and docs whose bus factor is 1 or 0. */
  spofCount: number;
  /** Goals projected past their commitment. */
  atRiskGoals: number;
  divergentDocs: number;
}

/** Everything the engine knows about one state of the org (baseline, shocked or healed). */
export interface StateSnapshot {
  metrics: Metrics;
  goals: GoalOutlook[];
  schedule: Record<NodeId, NodeSchedule>;
  blockedItemIds: NodeId[];
  orphanedItemIds: NodeId[];
  stalledItemIds: NodeId[];
  orphanedDocIds: NodeId[];
  busFactors: BusFactorEntry[];
  spofs: Spof[];
  divergences: Divergence[];
  workloads: PersonWorkload[];
}

export interface FragilityReport extends StateSnapshot {
  referenceDate: IsoDate;
  warnings: string[];
}

// ---------------------------------------------------------------------------
// Simulation
// ---------------------------------------------------------------------------

export type ImpactKind =
  | 'removed' // epicentre: person gone
  | 'unavailable' // epicentre: person out of office
  | 'slipped' // epicentre: epic/issue slipped
  | 'capacity_cut' // epicentre: team
  | 'capacity_reduced' // person in a team whose capacity was cut
  | 'orphaned' // work item with no assignee, or epic/goal that lost its owner
  | 'stalled' // work item whose assignee is out of office
  | 'blocked' // waits on something that is stuck or late
  | 'delayed' // finishes later (slower owner, or late work inside an epic)
  | 'orphaned_doc' // doc with zero remaining active contributors
  | 'knowledge_loss' // doc that lost its main author but still has someone
  | 'at_risk'; // goal projected later

export type Severity = 'low' | 'medium' | 'high' | 'critical';

export interface CausalStep {
  /** Equal to `toId` for the first step (the shock itself). */
  fromId: NodeId;
  toId: NodeId;
  /** 'shock' for the first step, otherwise the type of the graph edge the impact travelled along. */
  edgeType: EdgeType | 'shock';
  /** The graph edges behind this step (two when the step crosses an epic, none for a shock). */
  edgeIds: EdgeId[];
  /** One plain-English sentence. */
  reason: string;
}

export interface ImpactedNode {
  nodeId: NodeId;
  nodeKind: NodeKind;
  /** 0 = epicentre, then 1..maxWaves. */
  wave: number;
  /** True hop distance from the nearest epicentre (may exceed `wave`). */
  hop: number;
  kind: ImpactKind;
  severity: Severity;
  /** How many business days later this node is now projected to finish. */
  slipDays: number;
  /** Ordered explanation from the epicentre to this node; answers "why is this node impacted?". */
  causalChain: CausalStep[];
}

export interface WaveEdge {
  fromId: NodeId;
  toId: NodeId;
  type: EdgeType;
  edgeIds: EdgeId[];
  /** true when this edge is on the node's causal chain. */
  primary: boolean;
}

export interface Wave {
  wave: number;
  nodeIds: NodeId[];
  /** Edges the shockwave travels along to reach this wave's nodes. */
  edges: WaveEdge[];
}

export interface SlipDistribution {
  p50: number;
  p80: number;
  p95: number;
  mean: number;
  /** Share of runs in which the commitment is missed, 0-1. */
  missProbability: number;
}

export interface MonteCarloGoal {
  goalId: NodeId;
  baseline: SlipDistribution;
  shocked: SlipDistribution;
}

export interface MonteCarloResult {
  seed: number;
  runs: number;
  goals: MonteCarloGoal[];
  /** Distribution of the worst slip across all deliverables. */
  overall: { baseline: SlipDistribution; shocked: SlipDistribution };
}

export interface MetricDelta {
  before: number;
  after: number;
  delta: number;
  direction: 'better' | 'worse' | 'same';
}

export type MetricsDiff = Record<keyof Metrics, MetricDelta>;

export interface MetricsBarRow {
  key: keyof Metrics;
  label: string;
  unit: string;
  higherIsBetter: boolean;
  baseline: number;
  shocked: number;
  healed: number | null;
}

export interface SimulationResult {
  referenceDate: IsoDate;
  /** The shocks that were applied (unknown targets are dropped and reported in `warnings`). */
  shocks: Shock[];
  params: EngineParams;
  epicentres: NodeId[];
  /** Sorted by wave, then severity (worst first), then id. */
  impacts: ImpactedNode[];
  /** `waves[0]` holds the epicentres. Ordered for animation. */
  waves: Wave[];
  baseline: StateSnapshot;
  shocked: StateSnapshot;
  diff: MetricsDiff;
  commitments: Commitments;
  monteCarlo: MonteCarloResult | null;
  warnings: string[];
}

// ---------------------------------------------------------------------------
// Rebalance
// ---------------------------------------------------------------------------

export interface CandidateBreakdown {
  /** Share of the linked docs' remaining active knowledge this person holds, 0-1. */
  docContribution: number;
  /** Share of the work in the same epic this person has done or is doing, 0-1. */
  epicExperience: number;
  /** 0.5 for the same project key, plus 0.5 for the same component. */
  domainExperience: number;
  /** 1 when on the team that owns the work (or the previous owner's team). */
  sameTeam: number;
  /** How much of the item fits in this person's free capacity after the shocks, 0-1. */
  headroom: number;
}

export interface CandidateScore {
  personId: NodeId;
  /** 0-100. */
  score: number;
  breakdown: CandidateBreakdown;
  /** Weighted mean of the four context signals (everything except headroom), 0-1. */
  familiarity: number;
  /** Effort multiplier this person would need (1.1 best ... 1.5 cold start). */
  rampUpFactor: number;
  /** true when the whole item (with ramp-up) fits in their headroom. */
  fits: boolean;
  headroomEffortDays: number;
  /** One sentence a human can read. */
  rationale: string;
}

export type RebalanceReason = 'orphaned' | 'stalled' | 'critical_path' | 'owner_lost';

interface ActionBase {
  /** Stable id, e.g. `reassign:<issueId>`. */
  id: string;
  /** Other actions that must be applied for this one to make sense. */
  dependsOn: string[];
  summary: string;
}

export interface ReassignIssueAction extends ActionBase {
  type: 'reassign_issue';
  issueId: NodeId;
  issueKey: string | null;
  /** 'assignee' moves the work; 'owner' only moves accountability for an epic. */
  role: 'assignee' | 'owner';
  fromPersonId: NodeId | null;
  toPersonId: NodeId;
  reason: RebalanceReason;
  rampUpFactor: number;
  effortDaysBefore: number;
  /** Remaining effort including the new owner's ramp-up. */
  effortDaysAfter: number;
  /** true when nobody had headroom and this assignment pushes the person past capacity. */
  overloadsAssignee: boolean;
  candidate: CandidateScore;
  /** The next-best people, for the "why not X?" view. */
  alternatives: CandidateScore[];
  /** Structured context comment to post on the Jira issue at write-back. */
  comment: string;
}

export interface CreateHandoverTaskAction extends ActionBase {
  type: 'create_handover_task';
  title: string;
  description: string;
  linkedIssueId: NodeId;
  linkedIssueKey: string | null;
  assigneeId: NodeId;
  /** The ramp-up effort made explicit. Already included in the reassigned item's `effortDaysAfter`. */
  estimateDays: number;
  labels: string[];
}

export interface DocHandoffAction extends ActionBase {
  type: 'doc_handoff';
  docId: NodeId;
  fromPersonId: NodeId | null;
  toPersonId: NodeId;
  candidate: CandidateScore;
  alternatives: CandidateScore[];
  note: string;
}

export interface SplitPart {
  personId: NodeId;
  /** Raw effort of this part, before ramp-up. */
  effortDays: number;
  rampUpFactor: number;
  /** The id this part has in the healed graph (the original id for the first part). */
  nodeId: NodeId;
  title: string;
  candidate: CandidateScore | null;
}

export interface SplitTaskAction extends ActionBase {
  type: 'split_task';
  issueId: NodeId;
  issueKey: string | null;
  fromPersonId: NodeId | null;
  reason: RebalanceReason;
  parts: SplitPart[];
  comment: string;
}

export type PlanAction = ReassignIssueAction | CreateHandoverTaskAction | DocHandoffAction | SplitTaskAction;

export interface UnresolvedItem {
  nodeId: NodeId;
  reason: string;
}

export interface RecoveryNumber {
  baseline: number;
  shocked: number;
  healed: number;
}

export interface HealedMonteCarlo {
  seed: number;
  runs: number;
  goals: Array<{ goalId: NodeId; healed: SlipDistribution }>;
  overall: SlipDistribution;
}

export interface RescuePlan {
  actions: PlanAction[];
  /** Things the plan could not fix, with the reason. */
  unresolved: UnresolvedItem[];
  /** Honest caveats: forced overloads, remaining single points of failure... */
  notes: string[];
  metrics: { baseline: Metrics; shocked: Metrics; healed: Metrics };
  /** Headline numbers, e.g. Ship Confidence 38 -> 84, slip 19d -> 4d. All computed by re-running the engine. */
  recovery: {
    shipConfidence: RecoveryNumber;
    projectedSlipDays: RecoveryNumber;
    /** Share of the lost Ship Confidence that the plan wins back (1 = all of it, and 1 when nothing was lost). */
    confidenceRecovered: number;
  };
  /** The shocked org after applying every action of the plan. */
  healed: StateSnapshot;
  /** Present when the simulation was run in Monte Carlo mode: the same seed and runs, on the healed org. */
  healedMonteCarlo: HealedMonteCarlo | null;
  /** How many candidate plans were evaluated by re-running the simulation. */
  evaluations: number;
}

export interface RebalanceOptions {
  /** How many alternatives to keep per action. Default 3. */
  maxAlternatives?: number;
  /** Also move or split work on the critical path of late deliverables. Default true. */
  crashCriticalPath?: boolean;
  /** Upper bound on critical-path moves. Default 4. */
  maxCrashMoves?: number;
  /** A critical-path move must win at least this many business days for some late deliverable. Default 1. */
  minGainDays?: number;
  /** Smallest part a task may be split into, effort-days. Default 1. */
  minSplitEffortDays?: number;
  /** Upper bound on simulation re-runs spent searching. Default 400. */
  maxEvaluations?: number;
}

export interface AppliedPlan {
  graph: OrgGraph;
  applied: string[];
  skipped: Array<{ actionId: string; reason: string }>;
}
