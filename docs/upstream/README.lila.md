<p align="center"><img src="docs/design/branding/web/logo-horizontal.png" width="420" alt="Lila Modeler"></p>

<p align="center">Open-source discrete-event simulation for BPMN processes — in the browser, on the desktop, from the CLI or through MCP.</p>

<p align="center">
  <a href="https://alambritodito.github.io/lila-modeler/app/"><img src="https://img.shields.io/badge/Try_it-web_app-6f42c1" alt="Try it"></a>
  <a href="https://github.com/AlambritoDito/lila-modeler/releases/tag/v1.0.2"><img src="https://img.shields.io/badge/Download-1.0.2_(macOS_%C2%B7_Windows_untested)-0969da" alt="Download 1.0.2 (macOS; Windows untested)"></a>
  <a href="docs/"><img src="https://img.shields.io/badge/Docs-docs%2F-6e7781" alt="Docs"></a>
  <a href="docs/COMING-FROM-BIZAGI.md"><img src="https://img.shields.io/badge/Coming_from-Bizagi_Modeler-bf8700" alt="Coming from Bizagi"></a>
  <a href="https://github.com/AlambritoDito/lila-modeler/actions/workflows/ci.yml"><img src="https://github.com/AlambritoDito/lila-modeler/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-Apache--2.0-1a7f37" alt="License: Apache-2.0"></a>
</p>

Read this in: [Español](README.lila.es.md)

## What is Lila Modeler

Lila Modeler is a discrete-event simulation (DES) engine for BPMN processes. You draw the process,
describe a scenario (arrivals, processing times, resources, calendars, costs), run it with
replications, read Bizagi-style result tables and compare scenarios side by side. It is inspired by
the simulation workflow of Bizagi Modeler and validated against its publicly documented examples;
it is not a drop-in replacement (see [How it compares](#how-it-compares-to-bizagi-modeler)).

The engine core has no dependencies and runs the same in Node, in a browser Web Worker and behind
an MCP server. The contracts — the process IR, the scenario format and the results format — are
documented in [`docs/`](../../docs/) before the code, and they are the part of the project that stays
stable.

![Model mode: bpmn-js editor with grouped palette, minimap and validation markers](../../docs/design/en/model.png)

## Features

- **Three modes in one window** — Model, Simulate and Results. Results shows the run on the diagram itself (heat map, bottlenecks, tokens) and holds the comparison.
- **Simulate in six steps** — Arrivals, Times, Routes, Resources, Calendars and Run, which cover
  Bizagi's four levels (validation, time, resources, calendars) without a level switch.
- **Distributions** — the 13 from BPSim 2.0 (including the empirical one) plus constant.
- **Replications with a 95% confidence interval**, always; seeded runs are deterministic byte for
  byte.
- **Resources and calendars** — pools with capacity, fixed and hourly costs; weekly calendars with
  per-shift capacity; "Assign lane" fills the resources of every task of a lane in one action.
- **Routing on the case's previous outcome** — `conditions: [{ flowTaken, probability }]` on the
  flows of an exclusive gateway.
- **Interrupting boundary timers** on tasks (first slice).
- **Results** — Bizagi's column names plus Lila's extras: p50/p90/p95, queue lengths, throughput,
  cost per case, bottleneck ranking, off-hours wait separated from resource wait. Export to CSV
  and XLSX.
- **Compare** — «Compare with…» in Results (a scenario without results is simulated when picked):
  six KPIs with their change, two maps side by side with the wait difference per task, and the
  per-metric tables with a significance marker (95% CI without overlap).
- **Tokens** — replays the run's event log over the Results map with per-element counters and dots
  on the flows (`Space` plays and pauses); no re-run.
- **Validate paths** — a Model tool (button over the canvas or `⌘K`): the didactic token animation
  of `bpmn-js-token-simulation`; it reads no scenario and produces no results.
- **`.lila` project file** — the project folder zipped. Save/open from the web app (download),
  double-click on the desktop.
- **Themes** — `eva-01` (dark, default), `papel` (light), `tieso` (light, ITESO blues), `akira` (dark, Neo-Tokyo) and `montana` (purple, bubblegum pink and gold, inspired by Hannah Montana Linux), plain JSON files.
- **English and Spanish** in the app, the CLI and the MCP server.
- **Desktop welcome screen** with recent projects (Electron only).
- **MCP server** with twenty-five tools, so an agent can read a project, create a process from a step list, edit and annotate it, validate, describe, run, compare, patch and export.

## Quick start

### Web

Open [alambritodito.github.io/lila-modeler/app/](https://alambritodito.github.io/lila-modeler/app/).
It starts with the restaurant example (`examples/pedido`) loaded. **File ▸ Save** (tooltip: Save
project) downloads a `.lila` file and keeps a browser copy to restore on reload; nothing is
uploaded anywhere.

### Share a project with a colleague

Sharing means passing around a portable `.lila` file, not simultaneous editing — there is no
account, backend or real-time sync. Use **File ▸ Save** (web, tooltip: Save project) or **Save
as…** (desktop) to get a `.lila`, send it however you'd send any file, and your colleague opens it
with **File ▸ Open** (tooltip: Open project) in the web app, **File ▸ Open project…** in the desktop app, or by
double-clicking it in Finder (see the macOS guide: the open-file route was verified with `open -a`; a physical Finder double-click was not). Found a reproducible
problem along the way?
[Open an issue](https://github.com/AlambritoDito/lila-modeler/issues/new/choose) — the bug template
asks for a minimal `.bpmn` file or scenario that shows it.

### Desktop app

The current release is [1.0.2](https://github.com/AlambritoDito/lila-modeler/releases/tag/v1.0.2), the current stable
version (also at <https://github.com/AlambritoDito/lila-modeler/releases/latest>). It attaches two installers and a
`SHA256SUMS` file to check them. Where each platform stands:

- **macOS (Apple Silicon)** — `Lila-Modeler-1.0.2-mac-arm64.dmg`. The platform the project is
  developed and tested on. The app is ad-hoc sealed but **not notarized**, so the first launch is
  blocked: after the first blocked attempt (double-clicking the app), go to **System Settings ▸
  Privacy & Security** and click **Open Anyway** next to the message naming the app, then confirm
  **Open**. On older macOS, Control-click the app ▸ **Open** ▸ **Open** works directly. Do not
  disable Gatekeeper to work around this. [`docs/BETA-MAC-GUIDE.md`](../../docs/BETA-MAC-GUIDE.md) walks
  through the whole flow, including checksum verification.
- **Windows** — the main channel is the **web app installed from Chrome or Edge**
  ([ADR-031](../../docs/DECISIONS.md)): open <https://alambritodito.github.io/lila-modeler/app/>, then
  **Install Lila Modeler** (the install icon at the right of the address bar in Chrome; **⋯ ▸ Apps ▸
  Install this site as an app** in Edge). It gets its own window and Start menu entry, opens `.lila`
  files on double click, saves back to the same file and works offline once it has been opened. No
  installer, no administrator rights, no SmartScreen warning. It has not been tested on a real
  Windows machine yet: [`docs/WINDOWS-PWA-TESTER-GUIDE.md`](../../docs/WINDOWS-PWA-TESTER-GUIDE.md) walks a
  non-developer through it and ends with a report template.
- **Windows installer (x64, secondary)** — `Lila-Modeler-1.0.2-win-x64.exe`, the NSIS installer built by CI. It is
  **not signed** and **has not been tested on a real Windows machine yet**: nobody has run it on a
  clean install, so expect rough edges. Windows SmartScreen will show “Windows protected your PC”;
  **More info ▸ Run anyway** lets you continue. SignPath Foundation declined to sign the installer
  until the project has users, so there is no signed Windows build to promise. Want to be the first
  tester? [`docs/WINDOWS-TESTER-GUIDE.md`](../../docs/WINDOWS-TESTER-GUIDE.md) is written for people who are
  not developers and ends with a report template.
- **Linux** — an AppImage is built by CI, untested, and not attached to the release.
- **Web** — runs in the browser; Chrome is the one tested. Safari acceptance is pending (#379). In
  Chrome and Edge it can be installed as an app (see Windows above, the same works on macOS and
  Linux); in other browsers Open uses the file picker and Save downloads the `.lila`.

The desktop app registers itself as the editor for `.bpmn` and `.lila` files and
tells you when a newer version is out (it does not update itself).

### Reporting a problem

If something breaks or reads wrong, use **Report a problem…** (desktop: **Help ▸ Report a problem…**;
web: the app menu, or ⌘K / Ctrl+K and type «report»). It opens GitHub's bug form with the version
and your platform already filled in; nothing is sent until you press **Submit**. Attach the smallest
`.lila` or `.bpmn` that shows the problem, and say what you expected to happen.

### CLI

Requires Node.js **22 or later**. The engine and the CLI are on npm as `@lila-modeler/engine` (under
the `latest` tag): `npx @lila-modeler/engine validate model.bpmn`. The examples below run from a
checkout, which also has the reference benchmark:

```bash
git clone https://github.com/AlambritoDito/lila-modeler.git
cd lila-modeler
npm ci
npm run build
```

`npx lila` resolves the workspace's own binary (`packages/engine/bin/lila.js`), with no registry
lookup. Three commands on the reference benchmark:

1. Validate the model:

```bash
npx lila validate examples/pedido/model.bpmn
```

2. Simulate the AS-IS scenario: tables on stdout + JSON + CSV + XLSX:

```bash
npx lila run \
  examples/pedido/model.bpmn examples/pedido/as-is.scenario.json \
  --seed 42 --replications 3 \
  --json out/result.json --csv out/csv --xlsx out/as-is.xlsx
```

3. Compare AS-IS against TO-BE (one more cashier) side by side:

```bash
npx lila compare \
  examples/pedido/model.bpmn \
  examples/pedido/as-is.scenario.json examples/pedido/to-be-3-cajeros.scenario.json \
  --seed 42 --replications 3
```

```
Compared scenarios
#  Name              File                                           Seed  Replications
-  ----------------  ---------------------------------------------  ----  ------------
0  AS-IS (base)      examples/pedido/as-is.scenario.json            42    3
1  TO-BE 3 cashiers  examples/pedido/to-be-3-cajeros.scenario.json  42    3

Process elements
Id                Name        Metric                               AS-IS (base)  TO-BE 3 cashiers
...
Task_TomarPedido  Take order  Average time (waiting for resource)  0.234564      0.0344 (-85.334633%)*
```

`--json` and `--xlsx` work in `run` and `compare`; `--csv` only in `run`; `--all` shows every
metric in `compare`. `--lang en|es` (any position) picks the output language; `--help` on any
subcommand lists the options. Formats: [`docs/SCENARIO_FORMAT.md`](../../docs/SCENARIO_FORMAT.md),
[`docs/RESULTS_FORMAT.md`](../../docs/RESULTS_FORMAT.md). Full reference, exit codes and a "for agents"
section: [`docs/CLI.md`](../../docs/CLI.md).

### MCP

`@lila-modeler/mcp` is an MCP server over stdio with twenty-five tools on the same engine: `validate_bpmn`,
`describe_process`, `run_simulation`, `compare_scenarios`, `patch_scenario`, `create_process`,
`get_process_outline`, `edit_process`, `export_diagram`, `export_document`, `export_results`,
`annotate_element`, `define_attribute`, `get_raci_matrix`, `import_scenario_sheet`, `export_scenario_template`,
`create_project`, `get_project`, `get_scenario`, `get_process_bpmn`, `put_process_bpmn`, `rename_process`,
`delete_process`, `rename_scenario`, `delete_scenario`.

```bash
claude mcp add lila -- npx -y @lila-modeler/mcp
```

Other clients take `"command": "npx"` and `"args": ["-y", "@lila-modeler/mcp"]`. From a checkout,
`lila mcp` starts the same server, and the repo ships a project-level `.mcp.json`, so opening
Claude Code at the repo root registers it on its own. Tool contracts and known limits (no cancellation; all I/O against the server's
disk) are in [`docs/MCP.md`](../../docs/MCP.md), with the setup for Claude Desktop, Codex and Hermes
Agent. The [agent guide](../../docs/AGENT_GUIDE.md) walks an agent through the whole flow: interview,
outline, scenario, run, document, and the open app reloading on its own.

## How it compares to Bizagi Modeler

Lila reproduces Bizagi's simulation workflow and checks its numbers against the four examples
Bizagi publishes (levels 1–4) with a ±5% tolerance
([test](../../packages/engine/test/bizagi-parity.test.ts)). That is an internal validation criterion,
not a claim of parity: the full checklist, with every documented difference and its cause, is in
[`docs/BIZAGI_PARITY.md`](../../docs/BIZAGI_PARITY.md); the screen-by-screen map for users is
[`docs/COMING-FROM-BIZAGI.md`](../../docs/COMING-FROM-BIZAGI.md).

| Capability | Bizagi Modeler | Lila Modeler |
|---|---|---|
| Four levels: validation, time, resources, calendars | ✓ | ✓ as the steps of Simulate (Arrivals, Times, Routes, Resources, Calendars, Run); no resources ⇒ infinite capacity, no calendar ⇒ 24×7 |
| Distributions | undocumented subset | the 13 from BPSim 2.0 (incl. empirical) + constant |
| Replications and determinism | replications only in what-if; partial seeding | always, with 95% CI; byte-for-byte deterministic |
| What-if comparison | ✓ | ✓ «Compare with…» in Results and `lila compare`, with deltas and significance marker |
| Results export | Excel | CSV and XLSX |
| Percentiles, queue lengths, throughput, cost per case, bottleneck ranking, off-hours wait | ✗ | ✓ |
| Live-counter animation | ✓ | ✓ tokens on the Results map replay the event log |
| Platforms | Windows only | web app (Chrome tested), macOS (tested); Windows through the web app installed from Chrome or Edge (untested on Windows), installer unsigned and untested; Linux AppImage untested |
| Importing a Bizagi `.bpmn` | — | diagram only: Bizagi does not export its simulation parameters |
| Document publishing (Word/PDF/web) | ✓ | ✓ process document in Word (.docx) or one printable HTML page; no templates or shared repository |
| Event-based gateway (timer and message branches) | ✓ | ✓ the first branch to elapse takes the token |
| Standalone message/signal/link events | partial | ✗ explicit validation error |
| Multi-instance task (parallel or sequential) | ✗ | ✓ `N` instances per entry, from `loopCardinality` or a distribution |
| Complex gateway, choreography | ✗ | ✗ out of scope |

### Known limitations

- **Supported BPMN profile**: start/end (none and terminate), intermediate timer, boundary timer
  (interrupting and not), event-based gateway with timer or message branches, tasks (all
  variants), call activity, multi-instance task or call activity, embedded subprocess, XOR/OR/AND gateways, lanes and pools. Anything else is an explicit validation error, never a silent failure
  ([`docs/SEMANTICS.md`](../../docs/SEMANTICS.md) §§ 2–3).
- **Calendars keep `run.start`'s UTC offset**: weekly, monthly and annual recurrence and holidays
  are supported, but there is no per-calendar timezone and no DST (`timezone` is a reserved field).

## Project layout

- `packages/engine` — `@lila-modeler/engine`: the engine core (`src/core/`, no dependencies), the BPMN
  parser, schemas, CSV/XLSX writers and the `lila` CLI.
- `packages/mcp` — `@lila-modeler/mcp` (on npm): the MCP server, a thin layer over the engine.
- `apps/web` — React 19 + Vite + bpmn-js editor and viewer.
- `apps/desktop` — Electron packaging of `apps/web`; `.github/workflows/desktop.yml` builds the
  three installers on `v*` tags and attaches the macOS DMG and the Windows `.exe` (plus checksums) to a draft Release.
- `examples/` — `pedido` (reference benchmark), `bizagi-levels` (Bizagi's published examples),
  `mm1`, `bizagi-exports` (real Bizagi exports from the BPMN MIWG).
- `docs/` — contracts and guides; `tools/` — build and check scripts; `site/` — the Pages landing.

## Documentation

English is the base language; Spanish versions live under `docs/es/`.

- [`SEMANTICS.md`](../../docs/SEMANTICS.md) — supported BPMN profile and the engine's exact semantics.
- [`SCENARIO_FORMAT.md`](../../docs/SCENARIO_FORMAT.md) — the JSON scenario.
- [`RESULTS_FORMAT.md`](../../docs/RESULTS_FORMAT.md) — results, CSV and XLSX.
- [`PROJECT_FORMAT.md`](../../docs/PROJECT_FORMAT.md) — the project folder and the `.lila` file.
- [`BPMN_EXTENSION.md`](../../docs/BPMN_EXTENSION.md) — the `lila:` namespace and the id policy.
- [`AGENT_GUIDE.md`](../../docs/AGENT_GUIDE.md) — the agent flow from an interview to a document, end to end.
- [`CLI.md`](../../docs/CLI.md) — the `lila` command line: every subcommand, exit codes, and a
  "for agents" section.
- [`MCP.md`](../../docs/MCP.md) — the MCP server and its twenty-five tools.
- [`THEMES.md`](../../docs/THEMES.md) — the theme format.
- [`DECISIONS.md`](../../docs/DECISIONS.md) — architecture decision records (ADR-001 … ADR-032).
- [`ROADMAP.md`](../../docs/ROADMAP.md) — the organizational roadmap: planned repository, catalog,
  tables, RACI, Insights, maps, risks and governance; current gaps and phased acceptance
  (research notes in [`docs/research/`](../../docs/research/README.md)).
- [`REPOSITORY_CONTRACT.md`](../../docs/REPOSITORY_CONTRACT.md) — the repository contract (RM-01,
  ADR-032): version 3 with catalog objects, identity, attachments and per-object storage, planned.
- [`BIZAGI_PARITY.md`](../../docs/BIZAGI_PARITY.md) — reference behaviour checklist and documented
  differences.
- [`COMING-FROM-BIZAGI.md`](../../docs/COMING-FROM-BIZAGI.md) — screen-by-screen guide for Bizagi users.
- [`BETA-MAC-GUIDE.md`](../../docs/BETA-MAC-GUIDE.md) — installing the unsigned desktop app on macOS.
- [`WINDOWS-PWA-TESTER-GUIDE.md`](../../docs/WINDOWS-PWA-TESTER-GUIDE.md) — installing the web app on Windows from Chrome or Edge, opening and saving `.lila` files, and reporting what happens.
- [`WINDOWS-TESTER-GUIDE.md`](../../docs/WINDOWS-TESTER-GUIDE.md) — trying the untested, unsigned Windows installer and reporting what happens.
- [`EXAMPLES_POLICY.md`](../../docs/EXAMPLES_POLICY.md), [`ORACLES.md`](../../docs/ORACLES.md),
  [`PAGES.md`](../../docs/PAGES.md) — examples policy, test oracles, Pages deployment.
- [`RELEASING.md`](../../docs/RELEASING.md) — cutting a version and publishing `@lila-modeler/engine` to npm.
- `LILA_MODELER_ESTRUCTURA.md` — project structure and milestones; `BACKLOG.md` — work breakdown
  (tickets live in GitHub Issues).

## Roadmap

Open epics, in [GitHub Issues](https://github.com/AlambritoDito/lila-modeler/issues?q=is%3Aopen+label%3Aepic):

- **#124** — extra BPMN coverage: BPSim and QBP adapters, and constructs beyond the supported
  profile (start/completion quantity, boundary, message and signal events, event-based gateway);
  for the simulator, #639: multi-instance, loops, error boundary events, boundary events on
  sub-processes, message and throw events.
- **#336** — trust and adoption: getting-started guide, signing and notarization (#109), publishing
  `@lila-modeler/engine` on npm (#48), usability validation.
- **#125** — self-hosted server. **#130** — process mining (parameters from event logs).
- **#497** — the organizational repository in the spirit of ADONIS (catalog, RACI, process maps,
  risks and controls), starting after the agent epic #527: see [`docs/ROADMAP.md`](../../docs/ROADMAP.md).

## Contributing

See [`CONTRIBUTING.md`](../../CONTRIBUTING.md) (setup, checks, PR process) and
[`CODE_OF_CONDUCT.md`](../../CODE_OF_CONDUCT.md). Before touching the engine, read `docs/SEMANTICS.md`,
`docs/SCENARIO_FORMAT.md` and `docs/RESULTS_FORMAT.md`. Repo rules (header of `BACKLOG.md`):

1. `packages/engine/src/core/` imports nothing from outside `core/`.
2. No ticket/PR closes without its acceptance test green.
3. Result column names follow Bizagi Modeler's public result tables.
4. All times in seconds, money in `run.currency`.
5. The BPMN `id` is the only key; the name never disambiguates.

Before opening a PR: `npm run typecheck && npm test && npm run check:links`.

## Brand assets

Download the [transparent Lila PNG (1254 × 1254)](../../docs/design/branding/sources/lila-transparent.png)
or the [web PNG (256 × 256)](../../docs/design/branding/web/lila-transparent.png).
See the [branding guide](../../docs/design/branding/README.md) for approved usage and
reproducible exports. The site and editor builds include the web asset at
`branding/lila-transparent.png`.

## License and NOTICE

Apache-2.0, see [`LICENSE`](../../LICENSE). Copyright 2026 Perfer Process; the Lila name and logos are
subject to [`NOTICE`](../../NOTICE). `examples/bizagi-exports/` is CC BY 3.0 from the BPMN MIWG (see
[its README](../../examples/bizagi-exports/README.md)). Runtime dependencies and their licenses are
listed in [`THIRD_PARTY_LICENSES.md`](../../THIRD_PARTY_LICENSES.md); the editor is
[bpmn-js](https://github.com/bpmn-io/bpmn-js), whose license requires the "Powered by bpmn.io"
mark to stay visible on the canvas.

Bizagi and Bizagi Modeler are trademarks of Bizagi. Lila Modeler is an independent open-source
project, not affiliated with or endorsed by Bizagi.
