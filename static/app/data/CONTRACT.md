# BlastRadius UI: resolver contract (reconciled with `src/forge/resolvers.ts`)

What the Custom UI bundles (`studio`, `issue-panel`, `macro`) call on the
Forge backend via `invoke(name, payload)` from `@forge/bridge`. The client is
[`forge.ts`](./forge.ts); the shared UI types are in [`types.ts`](./types.ts);
the canonical backend specification is [`src/forge/CONTRACT.md`](../../../src/forge/CONTRACT.md).

All three surfaces share the single `resolver` function in `manifest.yml`.
Simulations, fragility overlays, partial-approval re-evaluation (`evaluatePlan`),
and Monte Carlo run in the browser on the `OrgGraph` returned by `loadGraph`,
so canvas playback stays instant.

## Envelope

Every resolver returns `{ ok: true, data: T }` or `{ ok: false, error: { code, message } }`.
`forge.ts` unwraps the envelope and converts `{ ok: false }` into a `DataError`
with the safe user-facing message.

## Resolvers called by `forge.ts`

| Name | Payload | Backend response (`data`) |
| --- | --- | --- |
| `getContext` | `{ projectKey? }` | `{ accountId, displayName, cloudId, siteUrl, projectKey, issueKey, settings, demo, rovo }` |
| `loadGraph` | `{ projectKey?, scope: 'auto' }` | `{ graph, warnings, people, demoIds, presets, meta }` |
| `listScenarios` | `{ projectKey? }` | `{ scenarios: ScenarioRecord[] }` |
| `saveScenario` | `{ projectKey?, name, shocks, approvedActionIds, summary, referenceDate, graphName, graphOrigin }` | `{ scenario: ScenarioRecord }` |
| `deleteScenario` | `{ id }` | `{ deleted: string }` |
| `seedDemoOrg` | `{ projectKey?, spaceKey? }` | `{ status: 'ready' \| 'partial' \| 'blocked' \| 'already_seeded', projectKey, spaceKey, message, counts, cast, failures, warnings }` |
| `resetDemoData` | `{ projectKey? }` | `{ status: 'done' \| 'partial' \| 'nothing_to_reset', projectKey, message, deleted, alreadyGone, leftAlone, untrackedTagged, failures }` |
| `proposePlan` | `{ projectKey?, shocks, scope: 'auto', title? }` | `{ planId, title, demo, plan, names, truncated, simulation, warnings, meta }` |
| `applyPlan` | `{ planId, step: 'reassign' \| 'handover' \| 'brief', actionIds?, spaceKey? }` | `{ planId, step, status, done, alreadyDone, skipped, failed, items }` |

Notes:
- **Continuation on `partial`:** `seedDemoOrg`, `resetDemoData` and `applyPlan`
  checkpoint progress in Forge KVS and return `status: 'partial'` if the 25 s
  invocation budget is tight; `forge.ts` automatically loops up to 4 times.
- **Shared plan across write-backs:** `forge.ts` calls `proposePlan` once per
  `(projectKey, shocks)` and caches `planId` so `reassign` -> `handover` ->
  `brief` share one stored `PlanRecord` and one Confluence Executive Recovery
  Brief decision log.
- **Translated demo presets:** `loadGraph` returns `presets` with persona and
  epic IDs translated to the real Jira IDs of the seeded project; `useStudio`
  uses those directly.
- **Teamwork Graph bridge fallback:** Jira REST v3 and Confluence REST v2 are
  primary so freshly seeded items appear immediately. When backend Teamwork
  Graph enrichment returns `partial` or `unavailable`, `forge.ts` enriches
  Confluence page contributors (`confluencePageContributors`) and Jira epic
  goals (`jiraWorkItemGoals`) through `requestTeamworkGraph` in the browser
  (skipping `atlassianUserInTeams` because `teamsV2` returns 403 on the bridge;
  see `docs/PLATFORM_NOTES.md` section 2).

## Bridge calls the UI makes itself

| Call | When |
| --- | --- |
| `view.theme.enable()` | On start, so the host injects Atlassian `--ds-*` theme tokens. |
| `view.getContext()` | On start: `extension.project.key`, `extension.issue.key`, `extension.content.id`, `cloudId`, `timezone`. |
| `rovo.isEnabled()`, `rovo.open({ type: 'forge', agentKey: 'rebalance-agent', agentName: 'Rebalance', prompt })` | "Ask @Rebalance in Rovo". Prompt is always complete and read-only (`rovo.open` sends immediately). |
| `router.navigate({ target: 'module', moduleKey: 'blastradius-studio', projectKey })` | "Open BlastRadius Studio" from the issue panel and macro. |
| `requestTeamworkGraph(query, variables)` | Fallback enrichment for page contributors and epic goals when backend Teamwork Graph is rate-limited. |
