# ADR-0003 — Independent product branding; upstream attribution kept

Status: accepted (Phase 0, 1 Dec 2026).

**Context.** Upstream `NOTICE`: the Lila name, character and logos are brand assets of Perfer
Process; Apache-2.0 §6 grants no trademark rights. bpmn-js requires its "Powered by bpmn.io"
watermark to stay visible.

**Decision.** The product uses its own working name (**Bizmodel**, to be finalised) and its own
icon. `LICENSE`, `NOTICE` and `THIRD_PARTY_LICENSES.md` are kept, with a line added naming this
fork and its changes. The Lila brand assets are not used in the new UI. The bpmn.io watermark
stays visible on every canvas. Internal package names `@lila-modeler/*` stay until the new
packages exist (renaming them is a separate, recorded change).
