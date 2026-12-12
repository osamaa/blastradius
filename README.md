# BlastRadius

**An org earthquake simulator for Jira, Confluence and the Atlassian Teamwork Graph.** Remove a person, slip an epic or cut a team's capacity, watch the damage spread in three waves across work items, Confluence specs and goals, then get an evidence-based rescue plan and apply it with explicit confirmation. Also available in Rovo chat as the **`@Rebalance`** agent.

Built for **Atlassian Codegeist 2026**. 100% native Forge, **Runs on Atlassian** eligible, zero external egress.

- **Judges:** install link and a 3-minute walkthrough are in [JUDGES.md](JUDGES.md).
- **Privacy:** [PRIVACY.md](PRIVACY.md).
- **Screenshots:** [docs/screenshots/](docs/screenshots/). These come from the local preview and show the invented Quillpond org.

![BlastRadius Studio: a shockwave after the launch lead leaves](docs/screenshots/04-studio-shocked-light.png)

## What it does

| Surface | Where | What |
|---|---|---|
| **BlastRadius Studio** | Jira project page | Live graph of people, teams, epics, work items, Confluence specs and goals; fragility overlay (bus factor 1, silent doc divergence); chaos controls and drag-to-Blast-Zone; three-wave shockwave playback; Before / Shocked / Healed diff; Monte Carlo slip ranges; rescue plan with per-action approval; saved, comparable scenarios |
| **Local Blast Radius** | Jira issue panel | "What if this slips 1/2/4 weeks, or its assignee leaves?" with a mini shockwave |
| **BlastRadius Snapshot** | Confluence macro | Risk verdict, Ship Confidence, top single points of failure, last saved scenario |
| **`@Rebalance`** | Rovo agent + skill | 5 actions: `simulate-shock`, `propose-rebalance-plan`, `apply-reassignments`, `create-handover-tasks`, `publish-recovery-brief`. Write actions go through Rovo's native confirmation |

Write-backs (reassign issues with a context comment, create linked handover tasks, publish an Executive Recovery Brief page) always show a preview first and run only on the plan the user approved. **Seed Demo Org** creates a small invented company tagged `blastradius-demo`; **Reset Demo Data** removes only what it created.

## How it works

- **Data:** Jira REST v3 and Confluence REST v2 are the source of truth; Teamwork Graph (Preview) enriches with teams, contributors and goals. Everything runs `asUser()`.
- **Engine** (`src/engine/`): pure, deterministic TypeScript with zero runtime dependencies, shared by the Forge functions and the browser. Fragility analysis, wave propagation, schedule slip, seeded Monte Carlo and a rebalancer that ranks backup owners on graph evidence and re-simulates to measure each plan. See [src/engine/README.md](src/engine/README.md).
- **Backend** (`src/forge/`): resolvers, Rovo action handlers, ingestion, demo seeding and reset, Forge KVS storage, write-backs. UI contract: [src/forge/CONTRACT.md](src/forge/CONTRACT.md).
- **UI** (`static/app/`): one Vite + React + TypeScript codebase that builds three Custom UI bundles, follows Atlassian design tokens (light and dark), and draws the graph on a canvas.
- **Platform notes:** the Forge, Teamwork Graph and Rovo behaviour the code relies on is in [docs/PLATFORM_NOTES.md](docs/PLATFORM_NOTES.md).

## Run it locally

Requires Node 22.

```bash
npm install
npm run dev          # http://127.0.0.1:5199/studio/  (also /issue-panel/ and /macro/)
```

Outside Atlassian the UI runs on the built-in Quillpond demo org. Nothing is read from or written to any site.

```bash
npm test             # engine, backend and UI unit tests (Vitest)
npm run typecheck
npm run test:ui:install && npm run test:ui   # builds the 3 bundles, then Playwright + axe
```

## Deploy your own copy

`manifest.yml` contains the app id of the published app. To deploy your own copy, run `forge register` in a copy of this folder (it rewrites the manifest), then `npm run build:ui`, `forge deploy` and `forge install`. Keep Forge credentials in environment variables (`FORGE_EMAIL`, `FORGE_API_TOKEN`). Never commit them; `.forge/` and `.env*` are git-ignored.

## Originality

All code, the demo org and the docs in this repository were written from scratch for Codegeist 2026, starting on 9 Dec 2026. Every person, company, issue and page in the demo data is invented. Third-party packages are listed in `package.json` under their own licenses.

## License

[MIT](LICENSE)
