# BlastRadius Privacy Policy

**Effective date:** 12 December 2026  
**App owner:** Osama Romoh (`osama@adyouthink.com`)  
**Platform:** Atlassian Forge (`ari:cloud:ecosystem::app/d8cfbe37-992c-4c26-86ef-f42e3690d2cb`)

## 1. Zero Egress — Runs 100% on Atlassian

BlastRadius is a 100% native Atlassian Forge application with **zero external egress**:

- `manifest.yml` declares **no** `permissions.external`, **no** `remotes`, **no** `providers`, **no** web triggers, and **no** third-party LLM endpoints.
- All frontend assets (including fonts and icons) are bundled locally in the Forge Custom UI static resources. No analytics, CDNs, or remote trackers are loaded.
- All simulation math runs locally in the user's browser or inside Atlassian's Forge Node.js runtime.
- The `@Rebalance` agent runs on Atlassian's native Rovo runtime.

## 2. Data Accessed and Stored

BlastRadius operates strictly as the signed-in user (`asUser()`) using Atlassian-approved Jira REST v3, Confluence REST v2, and Teamwork Graph API scopes:

- **Read on demand:** Jira project issues, epics, assignees, issue links, remote links, Confluence pages and version contributors, and Teamwork Graph teams/goals for the project you open.
- **Stored in Atlassian Forge KVS (inside your Atlassian site boundary):**
  - Saved what-if scenarios (`scenario:<id>`) and rescue plan records (`plan:<id>`) so approved write-backs execute idempotently on the exact plan shown.
  - Seeded practice-org tracking records (`seed:<PROJECT>`) so `Reset Demo Data` removes only items created by `Seed Demo Org` that still carry the `blastradius-demo` label.
  - Default Confluence space preference (`settings`) and last-opened project key (`last:<accountId>`).
  - Short-lived (15-minute) Teamwork Graph enrichment cache (`twg:<PROJECT>`).
- **No external storage:** No customer data, account IDs, issue contents, or Confluence pages are ever transmitted to or stored on any server outside Atlassian's Forge infrastructure.

## 3. Data Deletion

- **Practice data:** Click **Demo data → Reset Demo Data** inside BlastRadius Studio to delete all tracked Jira issues, handover tasks, and Confluence pages tagged `blastradius-demo`.
- **Saved scenarios:** Delete individual scenarios from the **Scenarios** dialog inside BlastRadius Studio.
- **Full removal:** Uninstalling BlastRadius from your Atlassian site removes access immediately and clears app-scoped Forge storage per Atlassian's Forge data lifecycle policy.

## 4. Contact

Questions or privacy requests: `osama@adyouthink.com`.
