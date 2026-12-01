# Baseline (Phase 0, 1 Dec 2026)

Upstream commit `d5f6f69` (v1.0.2). Linux laptop, Node 22.22.3, npm ci (425 packages). Another
project's Docker stack was running on the same machine, so timing-based tests ran under load.

## Automated tests (`npm test` = build + vitest)

| Run | Files | Tests | Result |
|---|---|---|---|
| Full suite | 268 (1 skipped) | 4,401 | 4,392 passed, **8 failed**, 1 skipped; 293 s |
| The 7 failing files again, alone | 7 | 362 | 360 passed, **2 failed** |

All 8 first-run failures are timing-related: 5 × "Test timed out in 5000ms", 1 × vitest worker
RPC timeout, and the 2 App tests whose "Saved" status had not appeared yet when they asserted.
Alone, 6 of them pass. The two that still fail are speed checks for this machine:

- `packages/engine/test/performance.test.ts`: 100,000 cases × 5 tasks took 3.63 s against a 3 s
  limit.
- `packages/engine/test/project-fs/save-run.test.ts` "lila run --save needs a .lila…": hit the
  5 s default timeout (5.5 s).

No functional assertion fails. **Baseline: green, apart from 2 speed limits on this laptop.**
New work must not add failures; these two are tracked, not fixed upstream.

## Behaviour checked by running it

| Capability | How | Result |
|---|---|---|
| CLI validate | `lila validate examples/pedido.lila` | 0 errors, 1 warning `W-MSGFLOW` (2 message flows ignored) |
| CLI simulate | `lila run examples/pedido.lila as-is` and `to-be-3-cajeros`, seed 1, 2 replications | per-element table; the "3 cashiers" scenario cuts the wait at "Take order" from 0.23 to 0.03 min |
| Determinism | same run twice, `--json` | byte-identical files |
| MCP server | stdio `initialize` + `tools/list` | `lila-mcp 1.0.2`, 25 tools |
| Web app | Vite dev server, headless Chromium | loads with 0 page errors; the editor shows the sample order model; **Run simulation** ran 30 replications; Results showed the summary, bottleneck overlay, task table and replay player (Play/Reset, speed, scrubber); the Tokens and Heat map views and **Validate paths** (token animation) are present |
| Desktop | — | not run (macOS Electron target) |
