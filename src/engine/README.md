# BlastRadius engine

The simulation core of BlastRadius: what breaks, in what order, and how to fix
it when a person leaves, a milestone slips or a team loses capacity.

- Pure TypeScript, **zero runtime dependencies**, no Node-only or browser-only
  APIs. It is type-checked without the DOM and Node type libraries, so it
  cannot reach for either. The same code runs in a Forge function and in the
  Custom UI bundle.
- **Pure and deterministic.** No function mutates its input, reads the clock or
  calls `Math.random`. Same graph, same shocks, same options: same output,
  byte for byte, in any order of nodes and edges.
- **Never throws on real-world data.** Missing owners, missing dates, null
  edges, cycles and empty graphs are handled with documented defaults and
  reported in `warnings`.

```ts
import { analyzeFragility, simulate, proposeRebalance, applyPlan, evaluatePlan } from './engine';

const report = analyzeFragility(graph);                       // bus factors, SPOFs, divergence, Ship Confidence
const result = simulate(graph, [{ type: 'remove_person', personId }], { monteCarlo: { runs: 500, seed: 7 } });
const plan   = proposeRebalance(graph, result);               // rescue plan + healed metrics
const healed = evaluatePlan(graph, result, plan, approvedIds); // metrics for the subset a human approved
const next   = applyPlan(graph, plan, approvedIds).graph;      // the graph after those actions
```

| File | What it holds |
| --- | --- |
| `types.ts` | The graph model and every result type. Plain JSON-serializable data. |
| `graph.ts` | Input sanitising, indexing, defaults (`DEFAULT_PARAMS`). |
| `dates.ts` | Calendar and business-day math on integers (no `Date`, no time zones). |
| `schedule.ts` | The schedule model. |
| `fragility.ts` | Bus factor, SPOFs, silent divergence, Ship Confidence, `analyzeFragility`. |
| `simulate.ts` | Shocks, cascade waves, causal chains, Monte Carlo, `simulate`. |
| `rebalance.ts` | Backup ranking, plan search, `proposeRebalance`, `applyPlan`, `evaluatePlan`. |
| `prng.ts` | Seeded PRNG (mulberry32) and the triangular distribution. |

## 1. The model

An `OrgGraph` is `{ schemaVersion, referenceDate, nodes, edges }`.
`referenceDate` is "today": every projection is in business days from it.

**Nodes:** `person`, `team`, `epic`, `issue`, `doc` (a Confluence page), `goal`.
**Edges** (`from` -> `to`):

| Type | Direction | Meaning |
| --- | --- | --- |
| `member_of` | person -> team | |
| `assigned_to` | epic/issue -> person | who does the work |
| `owned_by` | epic/issue/doc/goal -> person | who is accountable |
| `contributed_to` | person -> doc/epic/issue | `weight` and `lastActivity` |
| `child_of` | issue -> epic | |
| `blocks` | epic/issue -> epic/issue | `to` cannot start before `from` is finished |
| `documents` | doc -> epic/issue | |
| `supports` | epic -> goal | |
| `owned_by_team` | epic/issue/doc/goal -> team | |

Every node and edge carries `source`: `teamwork-graph`, `jira`, `confluence` or
`demo`, for the data-source badges.

**Defaults for sparse data** (applied while computing, never written back):

| Missing | Treated as |
| --- | --- |
| `status` | `todo` |
| `priority` | `medium` |
| `remainingEffortDays` | 3 days (issue), 5 days (epic without children); 0 when done |
| `capacityDaysPerWeek` / `baseLoadDaysPerWeek` | 5 / 0 |
| assignee or owner | the item is unowned and treated like an orphaned item |
| goal `targetDate`, work `dueDate` | the baseline projection becomes the commitment |
| contribution `weight` / `lastActivity` | 1 / counts as recent |
| doc dates | the doc cannot be flagged as divergent |
| edge with a null, unknown or wrong-kind endpoint | ignored, counted in `warnings` |
| a cycle in `blocks` | the edge that closes it is ignored, named in `warnings` |
| `referenceDate` | 2026-01-05, with a warning |

`baseLoadDaysPerWeek` is the load that is *not* in the graph (meetings,
business as usual). The load from the graph's own work items is derived.

## 2. Schedule model

Times are business days from the reference date (Monday to Friday; public
holidays are not modelled; the reference day itself is not a working day).
For an open leaf item `i` (an issue, or an epic with no child issues) assigned
to person `p`:

```
velocity(p) = max(0.1, (capacity_p - baseLoad_p) * cutFactor_p / 5)     effort-days per business day
ahead_i     = effort of p's items queued before i   (queue order: due date, priority, id)
ready_i     = outOfOffice_p + ahead_i / velocity(p)
gate_i      = latest finish of everything that blocks i or blocks i's epic
start_i     = max(gate_i, ready_i)
finish_i    = start_i + effort_i / velocity(p) + slip_i

epic finish = latest finish of its items          goal finish = latest finish of its epics
```

- **Unowned work** waits `orphanPickupDelayDays` (10) for somebody to pick it
  up, then costs `coldRampUpFactor` (1.5) times its effort at full-time pace.
  Work orphaned by a shock gets the worse of that and what its previous owner
  would have achieved, so removing a person can never improve a projection.
- **Slip on an issue** adds N days to its finish. **Slip on an epic** shifts
  the finish of every open item in it by N while keeping the sequencing inside
  the epic, so everything the epic hands to other work arrives N days late.
- **Capacity cut** of X% multiplies the time people have for this work by
  (1 - X/100): a 50% cut doubles durations. A person in several cut teams takes
  the deepest cut once.
- **Out of office** for N days delays the start of that person's queue by N.

This is critical-path propagation (max and plus only) with a static per-person
queue bound. **Every shock can therefore only move finishes later**, which is
what makes Ship Confidence monotone; the tests assert it on random graphs.

What it is not: a resource-levelling solver. The queue bound assumes people do
not sit idle while blocked, so one person holding several items that all wait
on the same late blocker is projected optimistically. A serial per-person
schedule would be more realistic for that case but is not monotone (delaying
one task can let another finish earlier), and a simulator whose score can go
up when you break something is worse than one that is slightly optimistic.

## 3. Fragility

**Bus factor.** Each active person collects knowledge points on a unit: on a
doc, the weight of their recent contributions (within 180 days) plus 3 for
owning it; on an epic, 3 for owning it, 3 per open item assigned to them, plus
their contributions to the epic and its issues; on a goal, 3 for owning it plus
their points on its open epics. The bus factor is the smallest number of people
who together hold **more than 50%** of the points: how many departures it takes
to lose most of the knowledge. 0 means nobody is left.

After a shock, the knowledge of the people removed counts as already lost: the
bus factor is the number of *further* departures until more than half of the
*original* knowledge is gone. Measured naively, removing the dominant author of
a 60/20/20 page would leave a healthy-looking 50/50; measured this way a
removal never raises a bus factor.

**SPOF.** A person is a single point of failure for every unit with bus factor
1 where they are the top holder. `spofs` lists each such person with what they
hold. The `spofCount` metric counts *units* (open epics and docs with bus
factor 1 or 0), because a count of people would go down when a SPOF leaves.

**Silent divergence.** A doc that documents an epic (or one of its issues) is
divergent when it was modified after the epic started and
`lastOwnerReview` is missing or older than `lastModified`.

**Ship Confidence**, 0-100 per goal:

```
score = 100 * (0.40 * schedule + 0.25 * flow + 0.15 * resilience + 0.10 * docs + 0.10 * alignment)

schedule   = clamp((1.5 - F/T) / (1.5 - 0.8), 0, 1)    F = projected finish, T = time to the target
flow       = 1 - (open items blocked, orphaned or stalled) / (open items)
resilience = 1 - priority-weighted share of the goal's open epics and docs with bus factor <= 1
docs       = 1 - (orphaned docs) / (docs)
alignment  = 1 - (divergent docs) / (docs)
```

The scope of a goal is the epics that support it, their open items and the docs
that document them. Schedule is 1 with 20% buffer or more, 0.71 when finishing
exactly on the target, 0 at 50% over. The overall score is the mean of the goal
scores weighted by goal priority (low 1 to critical 4). With no goals in the
graph, the whole graph is scored as one scope.

The weights are a judgement call, not a fitted model: schedule dominates
because a goal is a date, flow is second because stuck work is the leading
indicator of a miss, and the three knowledge terms share 35 points because they
are risks rather than facts. They are parameters
(`params.confidenceWeights`). Each component, and so the score, can only go
down when work is blocked, orphaned, slowed or slipped, when a person is
removed or when a doc loses its contributors or its review.

## 4. Chaos engine

`simulate(graph, shocks, options)` scores the baseline, applies the shocks,
re-runs the schedule and explains the difference.

**Shocks:** `remove_person` (gone, or `outOfOfficeDays: N`), `slip`
(`businessDays` on an epic or issue; presets 5 / 10 / 20), `cut_capacity`
(`percent` on a team; presets 25 / 50 / 75). Any list of them is one compound
run. Invalid shocks are skipped and reported.

**Impacted nodes.** A node is impacted when a shock touches it (orphaned work,
an epic or goal that lost its owner, a doc that lost its last or its main
author, a person in a cut team) or when it is projected to finish later than in
the baseline. Each gets a `kind`, a `severity`, `slipDays` and a `causalChain`.

**Waves.** Wave 0 is the epicentre. An impact travels along person -> the work
they are assigned, the things they own and the docs they wrote; team -> member;
work -> the work it blocks; work item -> its epic; epic -> its goal; slipped
epic -> its open items. A node's wave is its shortest hop distance from an
epicentre; hops beyond `maxWaves` (3) are folded into the last wave and the
true distance stays in `hop`. Ownership and authorship mark a node as hit but
do not carry a delay, so a goal is always explained through the late work, not
through "its epic lost its owner". `waves[n]` lists the node ids and the edges
the shockwave travels along, ready to animate.

**Causal chain.** The ordered path from the epicentre to the node, one step per
edge, each with the graph edge ids and a plain-English sentence, for example:

> Priya Raman leaves the organisation. → "Launch run-of-show and go / no-go"
> (QMK-8) was assigned to Priya Raman and now has no owner. → "Launch Campaign"
> (QMK-1) cannot finish before its work item ..., which has no owner and now
> finishes 14 business days later. → "Quillpond Pro is generally available"
> (QP-G1) depends on "Launch Campaign" (QMK-1) ...; the goal is now projected
> for 2027-02-03, 9 business days past its commitment.

**Metrics** for the baseline and the shocked state: `shipConfidence`,
`blockedItems`, `orphanedItems`, `orphanedDocs`, `projectedSlipDays` (worst
slip past a commitment), `spofCount`, `atRiskGoals`, `divergentDocs`.
`diffMetrics` and `metricsBar(baseline, shocked, healed)` feed the Before /
Shocked / Healed bar. A blocked item is one flagged blocked, or waiting directly
or transitively on an item that is orphaned, stalled, slipped or blocked.

**Monte Carlo** (`options.monteCarlo = { runs, seed }`). Per run and per work
item: effort x Triangular(0.8, 1, 1.5), pick-up delay of unowned work x
Triangular(0.5, 1, 2), cold ramp-up x Triangular(0.8, 1, 1.35). Returns P50 /
P80 / P95 slip (nearest rank) and the probability of missing each goal, for the
baseline and the shocked state on the same draws. The PRNG is mulberry32 and the
sampling uses only + - * / and sqrt, so the same seed gives the same bytes in
Node and in every browser. The effort distribution is skewed late on purpose
(estimates overrun more often than they underrun), so the median slip is
usually worse than the deterministic one.

## 5. Rebalance optimizer

`proposeRebalance(graph, result)` returns typed actions (`reassign_issue`,
`create_handover_task`, `doc_handoff`, `split_task`), the candidates considered
for each, and healed metrics.

**Ranking a backup**, per (item, person), from the graph:

| Signal | Weight | Meaning |
| --- | --- | --- |
| `docContribution` | 0.30 | their share of the knowledge of the linked docs, as it was before the shock |
| `epicExperience` | 0.20 | their share of the same epic before the shock |
| `domainExperience` | 0.10 | 0.5 for the same project key, plus 0.5 for the same component |
| `sameTeam` | 0.15 | on the team that owns the work |
| `headroom` | 0.25 | how much of the item fits in their free capacity after the shocks and after what the plan already gave them |

The first four form *familiarity*, which sets the ramp-up the new owner pays:
1.1x for the best possible backup up to 1.5x for a cold start. A person removed,
inactive or out of office is never a candidate. Each candidate carries the score
breakdown and a one-sentence rationale.

**Building the plan:**

1. Orphaned work, global greedy: the best-scoring (item, person) pair where the
   person has context and the ramped-up item fits in their headroom is booked
   first, then the next. It is not round-robin: one person keeps getting work
   while they are the best fit and have room.
2. What fits no familiar person is split between two of them; failing that it
   goes to somebody with room but no context, called out as a cold start;
   failing that it goes to the best-scoring person anyway with
   `overloadsAssignee: true` and a note saying by how much.
3. Repair with the simulation in the loop: near-ties (within 5 score points) are
   settled by re-running the simulation, which spreads work and avoids new
   SPOFs. An assignment that would leave the org worse off than not making it
   is replaced or, if nobody does better, left in `unresolved` with the reason.
4. Crash the critical path: while a deliverable is late, try moving or
   splitting each item on its binding chain and keep the best move that wins at
   least a business day. This is what helps after a slip or a capacity cut.
5. Orphaned docs and ownerless epics go to the best-scoring candidate.
6. Do no harm: the plan may not end with a lower Ship Confidence or a larger
   slip than doing nothing; moves that would are taken out and listed.

The objective is weighted business days late, plus penalties for orphaned
items, overloaded people, orphaned docs and SPOF count. It is a greedy search
with local repair, not an optimal assignment.

**Healed numbers are measured, not estimated.** The plan is applied to a copy of
the graph and the same simulation is re-run against the original commitments.
`recovery` holds baseline / shocked / healed for Ship Confidence and slip.
`create_handover_task` is a write-back artefact: its estimate is the ramp-up
effort, already included in the reassigned item's `effortDaysAfter`, so ticking
it on or off changes no number. `applyPlan(graph, plan, ids)` applies a subset;
`evaluatePlan(...)` returns the healed metrics for that subset.

## 6. Limits worth knowing

- Skills are not modelled. The engine knows who has context, not who is
  qualified; a plan can propose a non-lawyer for legal work and says when a
  choice is a cold start. A human approves every action.
- Effort defaults (3 days per issue without an estimate) drive the schedule on
  sparse data. The result is only as good as the estimates.
- Unowned work is assumed to be picked up after 10 business days. That is a
  parameter, not a fact.
- Business days are Monday to Friday everywhere.

## 7. Verification

`npm test` runs 148 tests: wave and schedule results computed by hand on a small
graph, causal chains, business-day math, compound shocks, cycles, malformed
input, determinism (deep-equal and byte-identical, any input order),
monotonicity of Ship Confidence under every shock on random graphs, the
rebalance rules, and the exact headline numbers of the three demo presets.
`npm run bench` prints timings and fails if the demo org leaves the 100 ms
budget.

Measured on the build server (Node 22, one run of `npm run bench`, 9 Dec 2026;
your machine will differ):

| What | Median | p95 |
| --- | --- | --- |
| Demo org (46 nodes): `simulate` | 0.8 to 1.0 ms | 1.8 ms |
| Demo org: `simulate` + `proposeRebalance`, deterministic | 4.9 to 16 ms | 25 ms |
| Demo org: `simulate` with 500 Monte Carlo runs | 7.5 ms | 19 ms |
| 1,000-node synthetic org: `simulate`, one shock | 18 ms | 27 ms |
| 1,000-node synthetic org: `simulate`, three shocks | 24 ms | 31 ms |
| 1,000-node synthetic org: `simulate` with 200 Monte Carlo runs | 55 ms | 70 ms |
| 1,000-node synthetic org: `proposeRebalance` (176 actions) | 3.3 s | 3.5 s |

The rebalance search re-runs the whole simulation for every candidate plan (213
times in the last row), so it scales with the number of items to place. That
synthetic org has about 90 unowned items on purpose; run it off the UI thread
for graphs of that size.
