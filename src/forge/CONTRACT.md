# BlastRadius backend contract (Custom UI <-> Forge resolver)

Written by the backend worktree on 9 Dec 2026, because no `static/**/data/CONTRACT.md` existed yet. Every function below is deployed to `development` and was called live on the demo site. If the Studio UI's contract differs, reconcile the names here: the payloads are the engine's own types, so only names should need to move.

```ts
import { invoke } from '@forge/bridge';
const reply = await invoke('loadGraph', { scope: 'auto' });
if (reply.ok) use(reply.data); else show(reply.error.message);
```

## Envelope

Every resolver returns one of:

```ts
{ ok: true,  data: T }
{ ok: false, error: { code: string, message: string } }   // message is safe to show to the user
```

No resolver throws. Partial data comes back as `ok: true` with `warnings: string[]` (plain sentences, safe to show). Error codes: `NOT_SIGNED_IN`, `NO_PROJECT`, `NO_SHOCKS`, `NO_ID`, `NO_PLAN`, `STALE_SHOCKS`, `APPLY_FAILED`, `STORAGE`, `UNEXPECTED`.

**Project.** Every function takes an optional `projectKey`. Without it the backend uses the project the module is opened in (project page), the issue's project (issue panel), or the last project this user opened (Confluence macro). If none is known: `NO_PROJECT`.

**Time limit.** A resolver has 25 seconds. `seedDemoOrg`, `resetDemoData` and `applyPlan` save their progress and answer `status: 'partial'` when they run short; call the same function again until the status changes.

Types named below (`OrgGraph`, `Shock`, `SimulationResult`, `RescuePlan`, `PlanAction`, `Metrics`, `DemoPreset`) are the engine's, from `src/engine/types.ts` and `src/data/demo-org.ts`.

## Functions

### `getContext()`

```ts
data: {
  accountId: string; displayName: string | null;
  cloudId: string; siteUrl: string;            // "https://<site>.atlassian.net"
  moduleKey: string | null;                    // blastradius-studio | blastradius-issue-panel | blastradius-macro
  extensionType: string | null;                // "jira:projectPage" | "jira:issuePanel" | "macro"
  projectKey: string | null; issueKey: string | null;
  settings: { spaceKey?: string | null };
  demo: { seeded: boolean; status: 'seeding' | 'ready' | null; seededAt: string | null; spaceKey: string | null;
          cast: Array<{ persona: string; role: string; playedBy: string | null }> };
  rovo: { agentKey: 'rebalance-agent'; agentName: 'Rebalance' };   // for rovo.open({ type: 'forge', ... })
}
```

### `loadGraph({ projectKey?, scope?, skipTeamworkGraph? })`

`scope`: `'auto'` (default: the practice org when it is seeded in this project, otherwise the project), `'demo'`, `'project'`.

```ts
data: {
  graph: OrgGraph;                 // feed straight into the engine
  warnings: string[];
  people: Array<{ nodeId: string; accountId: string | null; name: string; fictional: boolean; personaKey?: string | null }>;
  demoIds: Record<string, string>; // demo key ("epic:legal-compliance") -> node id in this graph
  presets: DemoPreset[];           // DEMO_PRESETS with ids translated to this graph; [] unless scope is demo
  meta: {
    projectKey: string; projectName: string | null; projectId: string | null;
    scope: 'demo' | 'project'; referenceDate: string; loadedAt: string; tookMs: number;
    stats: { issues: number; epics: number; people: number; docs: number; teams: number; goals: number; edges: number; bySource: Record<string, number> };
    sources: {
      jira: { ok: boolean; issues: number; truncated: boolean };
      confluence: { ok: boolean; pages: number };
      teamworkGraph: { status: 'ok' | 'partial' | 'unavailable' | 'skipped'; asked: number; answered: number; attempts: number; rateLimited: number; cachedAt: string | null };
    };
    demo: { seeded: boolean; status: 'seeding' | 'ready' | null; seededAt: string | null; spaceKey: string | null; fictionalPeople: number };
  };
}
```

Node ids: `person:<accountId>` (or the persona's demo key for a fictional person), `epic:<jiraIssueId>`, `issue:<jiraIssueId>`, `doc:<confluencePageId>`, `team:<teamUuid>` or `team:marketing` (demo), `goal:<goalKey>` / `goal:version:<id>` / demo goal keys. Every node and edge has `source`: `jira`, `confluence`, `teamwork-graph` or `demo`. An "epic" is any issue type at hierarchy level 1 or above (Epic, Deliverable, Campaign...).

Measured on the demo site: 1.7 to 3.9 s. Capped at 300 work items, 60 link look-ups and 25 pages; a cap that bites is reported in `warnings`. Freshly seeded data is there at once because structure comes from REST, not from the graph.

### `listSpaces()`

`data: { available: boolean; spaces: Array<{ id: string; key: string; name: string; type: string | null }>; message: string | null }`. `available: false` means Confluence is not connected to the app.

### `saveSettings({ spaceKey })`

`data: { spaceKey: string | null }`. The default Confluence space for briefs and practice pages.

### Scenarios (Forge KVS)

```ts
listScenarios({ projectKey?, allProjects? })   -> data: { scenarios: ScenarioRecord[] }   // newest first
saveScenario({ id?, name, shocks, summary? })  -> data: { scenario: ScenarioRecord }      // id given = overwrite
deleteScenario({ id })                         -> data: { deleted: string }

ScenarioRecord = {
  id: string; name: string; projectKey: string; shocks: Shock[];
  createdBy: string; createdAt: string;
  summary?: { baseline: Metrics; shocked: Metrics } | null;
  origin: 'studio' | 'rovo';   // scenarios run from Rovo chat appear here too
}
```

### `seedDemoOrg({ projectKey?, spaceKey? })`

Creates the practice org ("Quillpond") in the project, as the current user: 6 epics, 15 work items, 17 "Blocks" links, 7 Confluence pages, each page linked from the work it documents. Measured: 16 s, one call.

```ts
data: {
  status: 'ready' | 'partial' | 'blocked' | 'already_seeded';
  projectKey: string; spaceKey: string | null; message: string;
  counts: { epics: number; issues: number; links: number; pages: number; realPeople: number; fictionalPeople: number };
  cast: Array<{ persona: string; role: string; playedBy: string | null }>;   // playedBy null = fictional
  failures: Array<{ item: string; reason: string }>;
  warnings: string[];
}
```

`blocked` = nothing was created and `message` says why (no epic-level issue type, no permission to create). After `ready`, call `loadGraph()`.

### `resetDemoData({ projectKey? })`

Deletes only items that are both tracked by the seeder and still tagged `blastradius-demo`. Handover tasks and briefs made on the practice org are tracked and removed too. Safe to run twice.

```ts
data: {
  status: 'done' | 'partial' | 'nothing_to_reset';
  projectKey: string; message: string;
  deleted: { issues: number; pages: number };
  alreadyGone: { issues: number; pages: number };
  leftAlone: Array<{ item: string; reason: string }>;   // tracked, but somebody removed the tag: kept
  untrackedTagged: number;                              // carries the label but was not made by us: never touched
  failures: Array<{ item: string; reason: string }>;
}
```

### `simulate({ projectKey?, shocks, scope?, monteCarlo? })`

Optional: the UI can run the engine itself on `loadGraph().graph` and get the same numbers. `monteCarlo: { runs?, seed? }`.

`data: { result: SimulationResult; warnings: string[]; meta }`

### `proposePlan({ projectKey?, shocks, scenarioId?, scope?, maxReassignments?, title? })`

Reloads the graph, runs the engine and stores the plan so that `applyPlan` acts on exactly what was shown.

```ts
data: {
  planId: string; title: string; demo: boolean;
  plan: RescuePlan;                       // the engine's plan, complete
  names: Record<nodeId, { label: string; key: string | null; url: string | null; accountId: string | null }>;
  truncated: boolean;                     // true if more than 60 actions and the stored plan was cut
  simulation: { shocks: Shock[]; diff: MetricsDiff; warnings: string[] };
  warnings: string[]; meta;
}
```

### `getPlan({ planId })`

`data: { plan: PlanRecord }`: the stored plan with `results` (per-action outcomes so far) and `log` (the decision log).

### `applyPlan({ planId, step, actionIds?, spaceKey? })`

`step`: `'reassign'` | `'handover'` | `'brief'`. One step per call. `actionIds` limits a step to the approved actions (omit for all). The UI must show its own confirm dialog first; Rovo's confirmation only covers the chat path.

```ts
data: {
  planId: string; step: 'reassign' | 'handover' | 'brief';
  status: 'complete' | 'partial' | 'nothing_to_do';
  done: number; alreadyDone: number; skipped: number; failed: number;
  items: Array<{ actionId: string; item: string; ok: boolean;
                 outcome: 'done' | 'already_done' | 'skipped' | 'failed';
                 detail: string; key?: string | null; url?: string | null; at: string }>;
}
```

- `reassign`: for each `reassign_issue` and `split_task` action, sets the Jira assignee and adds one structured comment. A fictional person is `skipped`, with the reason.
- `handover`: creates one Task per `create_handover_task` action and per second half of a `split_task`, labelled `blastradius-handover`, linked ("Relates") to the work item it supports.
- `brief`: publishes "BlastRadius Executive Recovery Brief: <scenario> (<planId>)" in `spaceKey`, else the saved space, else the practice space, else a space with the project's key, else the first global space. Calling it again updates the same page (new decision-log rows) instead of creating another.

Every step is idempotent: a second call reports `already_done` and changes nothing.

## Teamwork Graph from the UI

`requestTeamworkGraph` from `@forge/bridge` answered 46 of 46 calls on the demo site, while the backend path was rate-limited part of the time (the backend retries and falls back; see `meta.sources.teamworkGraph`). The bridge cannot read team objects (`teamsV2` 403), so take teams from `loadGraph`. Graph rules and field names: `docs/PLATFORM_NOTES.md` sections 2 and 3.

## Rovo

`rovo.open({ type: 'forge', agentKey: 'rebalance-agent', agentName: 'Rebalance', prompt })` opens the chat and **sends the prompt immediately**. Give it a complete, read-only request that names the project, for example `What breaks in project MC if Ada Isadora is out for two weeks?`.
