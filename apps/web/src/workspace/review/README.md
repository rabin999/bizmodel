# Review pieces (Phase 4)

UI for EXT-09, EXT-10 and EXT-11. Mounted in the shell's Review mode (ADR-0009): `Workspace.tsx`
passes the open project's `ReviewApi` — the local repository (`model/backend.ts` `LocalBackend`) or
the server (`ServerBackend`) — with `onTarget` / `onChanged` so the revision bar follows.

| Export | Shows | Props |
|---|---|---|
| `ReviewWorkspace` | everything below, wired to the server through a `ReviewApi` | `api`, `role`, `initialTarget?` |
| `ApprovalPanel` | status, exact revision hash, validation summary, approve / request changes (blocked while validation has errors) | `state`, `validation`, `canDecide`, `onApprove(hash, feedback)`, `onRequestChanges(hash, feedback)` |
| `CompareView` | a draft against its approved base, by kind; renames as renames; changed steps | `diff` (`DiffResult`) |
| `ImpactList` | affected modules and processes (direct / indirect / through data, with the path), other objects, broken references and contracts | `impact` (`ImpactResult`) |
| `RegressionResults` | approved scenarios re-run: before → after, regressions first | `report` (`RegressResult`) |
| `CommentsPanel` | comments and change requests on a stable id, and a form to add one | `comments`, `anchors`, `onAdd?` |
| `ApprovalHistory` | every decision with revision, approver, role, time, validation and report hash | `approvals` |
| `VersionHistory` | approved versions, main model, drafts; new draft / restore / open | `list`, `onCreateDraft?`, `onRestore?`, `onOpen?` |
| `createReviewClient` | the server API (`packages/server`) | `{ baseUrl?, project, fetch? }` |

Data types are the server's own (`import type … from '@bizmodel/collab'`, nothing bundled).
Styles use only the shell's tokens (`review.css` next to the components), so light and dark work.
Words are in `strings.ts` (English) until they move into `strings.en.ts`.

## Mounting

In the shell (`Workspace.tsx`), the Review mode's `changes` view is a placeholder
(`ChangesView` in `views/ReviewViews.tsx`). To wire it:

```tsx
import { createReviewClient, ReviewWorkspace } from './review';

const api = useMemo(() => createReviewClient({ project: projectName }), [projectName]);
// in the view switch:
{view === 'changes' && <ReviewWorkspace api={api} role={user.role} />}
```

- `role` comes from `GET /api/me` (`owner`, `editor` or `reviewer`); only reviewers and the owner
  get the decision buttons (`canDecide`).
- Same-origin deployment is simplest (serve the web app and `/api` from one host, e.g. a reverse
  proxy in front of `bizmodel-server`); the cookie is `SameSite=Strict`.
- Without a server (local mode) the components still work with data from the CLI's `--json`
  output (same shapes): render `CompareView`, `ImpactList` and `RegressionResults` directly.
- Strings to move into the shell's tables: `strings.ts`. Tab labels reuse `.ws-tab`.

## Tests

`Review.test.tsx` renders every piece on real data (the POC shop with v1 approved and the
"suspended users cannot publish products" draft, computed by `@bizmodel/collab`).
`ReviewWorkspace.test.tsx` drives the assembled view against a real server over HTTP: the reviewer
is refused while validation has errors, requests changes, and approves v2 after the fix; an
editor gets no decision buttons. `testing.ts` builds that data (test-only).
