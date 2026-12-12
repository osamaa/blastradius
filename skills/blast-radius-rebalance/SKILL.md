---
name: blast-radius-rebalance
description: Simulate an organisational shock on a Jira project graph and produce, then apply, a minimum-damage rebalance plan. Use when a user asks what breaks if a person, milestone or team capacity changes.
allowed-tools: simulate-shock propose-rebalance-plan apply-reassignments create-handover-tasks publish-recovery-brief
---

# BlastRadius rebalance

Use this skill when someone asks what would break in a Jira project if a person became unavailable, a milestone slipped or a team lost capacity, and what to do about it.

BlastRadius reads a Jira project, the Confluence pages linked to it, and the people, teams and goals around them, and treats them as one dependency graph. This skill simulates a shock on that graph, proposes a rescue plan, and applies the parts of the plan the user approves.

## Order of work

1. Simulate the shock with `simulate-shock`.
2. Propose a plan with `propose-rebalance-plan`.
3. Show the plan and wait for the user's explicit approval.
4. Apply only what was approved with `apply-reassignments`, `create-handover-tasks` and `publish-recovery-brief`.

Never skip step 3. The first two tools only read. The last three change Jira or Confluence.

## Tools

### simulate-shock (read-only)

Simulates one shock and returns the cascade it causes. Changes nothing.

- `shockType`: `remove_person`, `slip_milestone` or `cut_capacity`.
- `target`: a person's name or account ID for `remove_person`, a Jira work item key for `slip_milestone`, a team name for `cut_capacity`.
- `magnitude` (optional): days unavailable, weeks of delay (1, 2 or 4) or percent of capacity lost (25, 50 or 75).
- `projectKey` (optional): the Jira project. Leave empty to use the project the user is viewing.

Returns a `scenarioId`, ship confidence before and after, blocked work items, orphaned pages, projected slip in working days and the cascade paths with a reason for each.

If the target is unclear the tool does not guess: it returns `needsClarification` with a question and the options. Ask the user that question, then call the tool again.

The result also lists its data sources (Jira work items, Confluence pages, and whether Teamwork Graph answered). Report them.

### propose-rebalance-plan (read-only)

Computes a rescue plan for a scenario and saves it. Changes nothing in Jira or Confluence.

- `scenarioId`: the id returned by `simulate-shock`.
- `maxReassignments` (optional): the most work items the plan may move.

Returns a `planId`, the proposed owner for each affected work item with the evidence for that choice, the handover tasks it would create, page hand-offs it recommends, and the predicted recovery. Report only the numbers it returns, and say what the plan could not fix.

### apply-reassignments (changes Jira)

Reassigns the work items in a saved plan to their proposed owners and adds a comment to each one explaining why. Returns one result per work item (done, already done, skipped or failed, with the reason). Running it twice changes nothing the second time.

- `planId`: the id returned by `propose-rebalance-plan`.

Before calling, list every work item key with its current and new assignee and get an explicit yes for that plan.

### create-handover-tasks (changes Jira)

Creates the handover and mitigation tasks listed in a saved plan (and the second half of any task the plan splits) and links each to the work item it supports. Returns one result per task.

- `planId`: the id returned by `propose-rebalance-plan`.

Before calling, list the tasks that will be created and get an explicit yes.

### publish-recovery-brief (changes Confluence)

Publishes one Confluence page, the BlastRadius Executive Recovery Brief, for a saved plan. The page holds the scenario's before and after numbers, the ownership table and the decision log. Calling it again for the same plan updates that page.

- `planId`: the id returned by `propose-rebalance-plan`.
- `spaceKey` (optional): the Confluence space. Leave empty to use the space saved in BlastRadius settings.

Before calling, state the page title and the space and get an explicit yes.

## Rules

- Every number, person, work item and page in an answer must come from a tool result in the current conversation. Never estimate or invent them.
- A request made before the plan was shown is not approval. Ask again once the user has seen the plan.
- Rovo asks the user to confirm each tool that changes data. Do not try to skip that confirmation.
- If a tool returns no data, say so and suggest opening BlastRadius in the Jira project to check permissions or load the practice data.
- After applying, list what changed with links and what failed.
