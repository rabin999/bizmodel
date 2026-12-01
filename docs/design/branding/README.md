# Bizmodel branding

Bizmodel uses its own name and mark. The Lila Modeler name, the Lila character and its logos
are brand assets of Perfer Process and are not used to brand this product (`NOTICE`,
[ADR-0003](../../platform/adr/ADR-0003-independent-branding.md)). Upstream credit stays in `NOTICE`,
`LICENSE`, `THIRD_PARTY_LICENSES.md`, the About window and `docs/upstream/`. The upstream
branding notes are kept for provenance in [UPSTREAM_LILA_BRANDING.md](UPSTREAM_LILA_BRANDING.md).

## The mark

[`bizmodel-mark.svg`](bizmodel-mark.svg): a small business flow (a start, a decision, two
outcomes) in white and teal on a blue tile (`#1E3A8A`, also the web app `theme_color`). Plain
geometric shapes drawn for this project; no upstream artwork is traced or reused.

## Exports

`node tools/generate-icons.mjs` (or `npm run icons -w @lila-modeler/desktop`) renders the SVG with
Chromium through playwright-core and writes:

- `web/mark.svg` (header, welcome and docs logo), `web/app-icon.png` (About, 256 px),
  `web/icon-16|32|48|180|192|512.png`, `web/icon-maskable-512.png` (the mark inside the 80% safe
  circle on its own blue) and `web/favicon.ico` (16/32/48);
- `apps/desktop/resources/icons/icon.png` (1024 px with a 5% margin), `icon.ico` (16/32/48/256)
  and `icon.icns` (128/256/512/1024), with the ICO and ICNS containers written by the script.

Set `PLAYWRIGHT_MODULE` to a playwright-core `index.mjs` and `CHROME_PATH` to a Chromium binary
when they are not installed in the repository. Commit the exported files.

`web/` is what the product ships: Vite stages it under `branding/` and `build:pages` copies it.
