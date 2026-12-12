# BlastRadius — Judge Install & 3-Minute Walkthrough

**BlastRadius** is a 100% native Atlassian Forge app (**Runs on Atlassian** eligible, zero external egress) that turns your Jira projects, Confluence pages, teams, and goals into an interactive organizational earthquake simulator, paired with the **`@Rebalance`** Rovo agent.

---

## 1. Install on Your Atlassian Site (~1 minute)

### Production Installation Link (Jira + Confluence)

Install **BlastRadius** (production v2.0.0) directly onto any Atlassian Cloud site where you are an **Organization Admin** (required by Atlassian for Teamwork Graph scopes):

```
https://developer.atlassian.com/console/install/d8cfbe37-992c-4c26-86ef-f42e3690d2cb?signature=AYABeNq8CHpc40Eq%2Fwxfs4T9514AAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBPjRzTK7uzneurKBRBmHMfAAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDGwe2Nkz6PpYkwaTrAIBEIA7paKnJKeaDsJ9kFZPXSjs92B66aqzgF0QM%2BnfuNigUCy1xtgJTh8%2Fbq0xb66M0IxemLaP9lf7iVJy%2FzYAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgHN7ko4wqVSmJmtPlSdPgBwAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMbsaCdpbTCByUXeK8AgEQgDvpMjY%2B3dAeI2di1ZZxBIWojwV41Kcs012dmKMGQNSgBve5tJ52mpWxQnIOQ9308Ie9BPAMo47BllIC9wAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEATerbegHcD8h%2B3EQEDgfBhcAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAxMG8DWfUr%2FxZCH0ekCARCAO8en7Q2XmCdoU2iV5QzYQA7Mxf7Sk3mY4sLl1AKJnTE%2BkqVTgd39Xu8pDuxjuJEi15Id46B8LdYdD8HOAgAAAAAMAAAQAAAAAAAAAAAAAAAAAP5eKjhhTt2ic%2BvdQifUFLP%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADIfck5Eu7or2IsUwOQiTHzmudgnKO4Kykm8QyK0XXDDnSX3hmVJQ%2FQKHlbBlBO9guJJWyEVSP7R5hwkn4%2BmOBDvGpg%3D&product=jira&product=confluence
```

**Install steps:**
1. Open the link above, select your Atlassian site, and approve both **Jira** (required) and **Confluence** (recommended so BlastRadius can link Confluence specs, publish Executive Recovery Briefs, and render the Impact Snapshot macro).
2. Confirm the 16 declared scopes (zero external egress, zero third-party servers).
3. Open any Jira project (for example a business/marketing project with an epic-level work item type such as *Epic*, *Deliverable*, or *Campaign*).

> **Offline / local preview option:** If you want to inspect the Studio, Issue Panel, and Confluence Macro without installing on a site, clone the repo, run `npm install && npm run dev`, and open `http://127.0.0.1:5199/studio/` (also `/issue-panel/` and `/macro/`). Everything runs deterministically in the browser on the built-in Quillpond demo org.

---

## 2. The 3-Minute Walkthrough

### Step 1 — Open BlastRadius Studio & Seed the Practice Org (0:00 – 0:45)
1. In your Jira project's top **Space navigation** bar, click **More** (if BlastRadius is in the overflow tabs) and select **BlastRadius**.
   - *Tip:* Click Jira's **Enter full screen** button (`Shift + Z`) in the project header for the widest canvas view.
2. BlastRadius immediately reads your live project (Jira REST v3 + Confluence REST v2 primary, enriched by Teamwork Graph) and displays **data-source provenance badges** (`Teamwork Graph`, `Jira`, `Confluence`) in the top bar.
3. For a complete cross-functional launch scenario without touching your real work, click **Demo data → Seed Demo Org** (or click **Seed Demo Org** directly from the empty state if the project has no open work).
4. Read the confirmation dialog — it states plainly that it creates only new items tagged `blastradius-demo` — and click **Seed Demo Org**.
   - In ~13–16 seconds, BlastRadius creates the invented **Quillpond** launch org (6 epics, 15 work items, 17 `Blocks` links, 7 Confluence pages with remote links) and immediately reloads the graph (`Seeded demo org` banner + `Jira`, `Confluence`, `Teamwork Graph`, and `Demo data` badges).
   - Notice the **Fragility overlay** already highlights Bus-Factor-1 halos (single points of failure), 1 silent-divergence doc warning (`Pricing Decision Record`), and baseline **Ship Confidence 94 / 100** across 3 launch goals.

### Step 2 — Trigger an Organizational Earthquake & Watch the 3 Waves (0:45 – 1:30)
1. In the left **Chaos controls** rail, click **1 · Lose the launch lead** (or drag any person node into the **Blast Zone** at the bottom of the canvas, or compound shocks by slipping an epic `+2w` or cutting a team `-50%`).
2. Watch the deterministic **3-wave shockwave** expand from the epicentre:
   - **Wave 1 (crimson, solid ring):** direct hits — 3 work items + 1 epic lose their owner, `Messaging & Positioning Brief` is orphaned, `Q1 Launch Plan` loses its main author.
   - **Wave 2 (amber, dashed ring):** downstream work blocked along `Blocks` links.
   - **Wave 3 (yellow, dotted ring):** launch goals pushed past commitment (`Ship Confidence` drops **94 → 54**, `Blocked Items` **0 → 7**, `Orphaned Docs` **0 → 1**, `Projected Slip` **0d → 9d**).
   - Use the bottom transport bar to **Replay**, step **Previous/Next wave**, or jump directly to **Epicentre / Wave 1 / Wave 2 / Wave 3**.
3. Click any impacted node (e.g., goal `QP-G1 · Quillpond Pro is generally available`) to open the **Inspect drawer** and read **"Why is this node impacted?"** — the engine's exact causal chain in plain English.

### Step 3 — Propose & Partially Approve a Rescue Plan (1:30 – 2:10)
1. Click **Healed** in the canvas view switch (or open the **Rescue plan** tab and click **Propose rescue plan**).
2. Review the ranked backup owners with **score breakdowns** (linked doc contributions, same-epic experience, same-project/component history, owning team, free capacity headroom) and plain-English rationales.
3. Uncheck 1–2 actions and watch the **Before / Shocked / Healed** diff bar re-evaluate live via `evaluatePlan` (full plan recovers Ship Confidence **54 → 88**, Blocked Items **7 → 0**, Projected Slip **9d → 0d**).
4. Optional: Click **Scenarios → Save** to persist the scenario to Forge KVS (you can save a second scenario like **Legal review slips 2 weeks** and tick both to compare side-by-side).

### Step 4 — Execute Approved Write-Backs & Ask `@Rebalance` in Rovo (2:10 – 2:45)
1. Under **Apply the approved actions**, test all three human-confirmed write-backs (each shows an explicit preview dialog before touching Jira or Confluence):
   - **Reassign issues** → updates Jira assignees + posts structured context comments, returning direct clickable Jira links.
   - **Create handover tasks** → creates linked `blastradius-handover` Jira tasks for the new owners.
   - **Publish recovery brief** → publishes **BlastRadius Executive Recovery Brief** in Confluence with the Before/Shocked/Healed diff table, ownership rationale table, handover tasks, caveats, and unified decision log.
2. Click **Ask @Rebalance in Rovo** to open the native Rovo chat panel with the **`Rebalance`** agent prefilled with a read-only simulation prompt for the current project. You can also ask `@Rebalance` directly in Rovo chat (e.g., *"Cut Marketing capacity by 50% in project MC and propose a rebalance plan"*); every write action triggers Rovo's native confirmation card before executing.

### Step 5 — Check the Issue Panel, Confluence Macro & Clean Reset (2:45 – 3:00)
1. **Jira Issue Panel (`Local Blast Radius`):** Open any seeded issue (e.g., *Finalize launch messaging and positioning*), click the **Apps** / **+** button in the issue header, and choose **Local Blast Radius**. Toggle **Slips +1w / +2w / +4w** or **Assignee leaves** to see the compact mini-shockwave and click **Open BlastRadius Studio**.
2. **Confluence Macro (`BlastRadius Snapshot`):** Edit any Confluence page, type `/BlastRadius`, and insert **BlastRadius Snapshot** to embed a static-friendly executive risk verdict, Ship Confidence ring, top SPOFs, and the diff of the latest saved scenario.
3. **Clean Reset:** Back in BlastRadius Studio, click **Demo data → Reset Demo Data** and confirm. BlastRadius deletes **only** tracked items that still carry `blastradius-demo` (including seeded issues, handover tasks, demo pages, and demo recovery briefs), leaving your site untouched at its exact pre-seed baseline.
