/**
 * BlastRadius Forge backend entry point. `manifest.yml` points at these exports:
 *
 *   index.resolver               Custom UI resolver (project page, issue panel, macro)
 *   index.simulateShock          Rovo action  simulate-shock           (GET)
 *   index.proposeRebalancePlan   Rovo action  propose-rebalance-plan   (GET)
 *   index.applyReassignments     Rovo action  apply-reassignments      (UPDATE)
 *   index.createHandoverTasks    Rovo action  create-handover-tasks    (CREATE)
 *   index.publishRecoveryBrief   Rovo action  publish-recovery-brief   (CREATE)
 */

import { buildResolver } from './forge/resolvers';

export const resolver = buildResolver().getDefinitions();
export { simulateShock, proposeRebalancePlan, applyReassignments, createHandoverTasks, publishRecoveryBrief } from './forge/actions';
