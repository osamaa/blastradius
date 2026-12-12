/**
 * BlastRadius engine: public API.
 *
 * Pure TypeScript, zero runtime dependencies, no Node-only or browser-only
 * APIs. Every function is deterministic and never mutates its inputs.
 *
 *   analyzeFragility(graph)                      -> bus factors, SPOFs, divergence, Ship Confidence
 *   simulate(graph, shocks, options)             -> cascade waves, causal chains, metrics, Monte Carlo
 *   proposeRebalance(graph, simulation, options) -> rescue plan with healed metrics
 *   applyPlan(graph, plan, selectedActionIds)    -> the graph after the approved actions
 *   evaluatePlan(graph, simulation, plan, ids)   -> healed metrics for an approved subset
 */

export type * from './types';

export { analyzeFragility, busFactorOf, isEpicOpen } from './fragility';
export { simulate, diffMetrics, metricsBar, explainImpact, severityOfSlip, DEFAULT_MONTE_CARLO_RUNS } from './simulate';
export {
  proposeRebalance,
  applyPlan,
  evaluatePlan,
  CANDIDATE_WEIGHTS,
  FAMILIAR_THRESHOLD,
  NEAR_TIE_POINTS,
} from './rebalance';
export {
  DEFAULT_PARAMS,
  SLIP_PRESETS,
  CAPACITY_CUT_PRESETS,
  PRIORITY_WEIGHT,
  resolveParams,
  emptyGraph,
  cloneGraph,
  makeEdgeId,
  buildIndex,
  describeNode,
} from './graph';
export type { GraphIndex, EdgeRef } from './graph';
export {
  DEFAULT_REFERENCE_DATE,
  toDayNumber,
  fromDayNumber,
  isBusinessDay,
  addBusinessDays,
  businessDaysBetween,
  addBusinessDaysIso,
  businessDaysBetweenIso,
  addCalendarDaysIso,
} from './dates';
export { mulberry32, normalizeSeed, triangular } from './prng';
