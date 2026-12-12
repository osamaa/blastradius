# BlastRadius: Forge, Teamwork Graph and Rovo platform notes

Technical facts the code relies on. Each was read in the Atlassian developer docs or observed against a live Forge development install (December 2026, Forge CLI 16.1.0, `@forge/api` 8.6.0, `@forge/bridge` 7.5.0). The Teamwork Graph API is in Preview, so re-check before relying on any of this.

## 1. Summary

1. **`@forge/teamwork-graph` is not the query API.** It is the connector (ingestion) SDK. Queries go through `api.asUser().requestTeamworkGraph()` in `@forge/api`, or `requestTeamworkGraph()` in `@forge/bridge`.
2. **The Rovo action module key is `action`**, not `rovo:action`.
3. **`app.rovo` metadata** (`tag`, `description`, `keywords`) is accepted by `forge lint` and `forge deploy` when logged in, and is required for apps with a `rovo:skill` module from 5 Jan 2027.
4. **Teamwork Graph only runs as the user**, never as the app (`api.asApp().requestTeamworkGraph` does not exist). Results are permission-filtered per user.
5. **Each curated query returns at most 25 rows per page** (`first` > 25 is an error).
6. **No curated query links Jira work items to Confluence pages.** Use Jira remote links and Confluence REST. Issue-to-issue links are available through `jiraWorkItemHierarchy(id, kinds)` (`BLOCKS`, `BLOCKED_BY`, `CHILD`, `PARENT`, `LINKED`).
7. **Graph freshness:** a new Jira issue appears in the graph within about 1 second; a new Confluence page took 1 to 4 minutes. Pre-seeded demo-site issues may be missing from the graph entirely. So BlastRadius builds its graph from Jira and Confluence REST first and treats Teamwork Graph as enrichment.
8. **Items created by the app account come back as `null` people** in the graph. The demo seeder writes with `asUser()`.
9. **Installing an app with Teamwork Graph scopes needs an org admin.**

## 2. Teamwork Graph: backend vs bridge

Measured with the same one-row query (`atlassianUserAssignedJiraWorkItems`, `first: 1`):

| Path | Result |
|---|---|
| Bridge `requestTeamworkGraph` from Custom UI | 46 of 46 calls OK (sequential, parallel and interleaved) |
| Backend `api.asUser().requestTeamworkGraph`, in resolvers and Rovo actions | about 1 in 5 calls OK, independent of call spacing |

- A failed backend call is **HTTP 200** with `data.<field>: null` and an error whose `extensions.code` is `PERMISSION_RATE_LIMITED` (`retryable: true`). It is not a quota: no rate-limit headers are returned.
- **Rule used in `src/forge/http.ts`:** REST is the source of truth. Backend graph reads go through one helper that retries on `PERMISSION_RATE_LIMITED` (up to 8 attempts, about 120 ms apart, inside a shared time budget) and on exhaustion reports "graph unavailable" as a warning, never an error.
- **Teams are backend-only.** Through the bridge, `atlassianUserInTeams` returns every edge with `node: null` and `teamsV2 ... status code is: 403`. The same query on the backend returns real teams. `atlassianTeamMembers` works on both paths.
- So the UI may enrich page contributors and work-item goals through the bridge, but takes teams from the backend's `loadGraph`.

## 3. Teamwork Graph rules that fail silently (HTTP 200)

| Trap | Behaviour |
|---|---|
| Operation name | Must look like `company_operation` (e.g. `blastradius_assignedWork`), otherwise a `DataFetchingException`. |
| Missing or admin-disabled scope | Success with empty results, no error. |
| `first` > 25 | Error, field null. |
| Selecting `cursor` on edges | Nulls every edge. Use `pageInfo { hasNextPage endCursor }`. |
| Short pages | A page can hold fewer rows than `first` and still have more. Loop on `hasNextPage`. |
| Deleted objects | The edge lingers as `node: null` with "has been deleted". Skip null nodes. |
| Unknown user ARI | Success with zero edges. |

Treat a call as successful only when `data.<field>` is non-null; keep non-null edges from partial results and record a warning. `node` is a union: select with inline fragments and always include `__typename`.

Field names that differ from what you might expect: `JiraWorkItem.summary` (no `title`), `ConfluencePage.title`, `AtlassianTeam.displayName`.

ARI formats:

| Object | ARI |
|---|---|
| User | `ari:cloud:identity::user/{accountId}` |
| Team | `ari:cloud:identity::team/{teamId}` |
| Jira work item | `ari:cloud:jira:{cloudId}:issue/{issueId}` (numeric id, not key) |
| Jira project | `ari:cloud:jira:{cloudId}:project/{projectId}` |
| Confluence page | `ari:cloud:confluence:{cloudId}:page/{pageId}` |

## 4. Rovo actions

- Handler signature: `handler(payload, context)`. `payload` holds the inputs plus `payload.context = { accountId, agentId, cloudId, moduleKey, userAccess }`. The second argument is `{ installContext, installation, principal: { accountId } }`.
- **The acting user is `context.principal.accountId`.** There is no `context.accountId` or `context.cloudId`.
- No project context arrives reliably, even when Rovo chat is opened from the app's project page: ask for or default the project key.
- Inputs are LLM-extracted and can be wrong. Validate every key, take the user from the context, and load plans from storage by id.
- `api.asUser()` works inside an action: writes are attributed to the chatting user.
- **Write confirmation is built into Rovo** for every action whose `actionVerb` is not `GET`; there is no manifest field for it. Rovo shows its own review panel and calls the function only after the user confirms.
- Action runtime limit: 55 seconds. Return value: string or JSON, max 5 MB.
- `rovo.open({ type: 'forge', agentKey, agentName, prompt })` from Custom UI **sends the prompt immediately**, so prefilled prompts must be complete and read-only.

## 5. Zero egress

The manifest declares no `permissions.external`, no `remotes`, no `providers`, no web triggers and no `llm` module (Forge LLMs are billed to the developer). Fonts and icons are bundled. With this setup `forge deploy` reports the app as eligible for **Runs on Atlassian**.
