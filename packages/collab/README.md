# @bizmodel/collab

Incremental collaboration for business models (ADR-0006): immutable approved versions identified
by a content hash, drafts from a version, diff by stable id, impact analysis, regression of the
approved scenarios, three-way merge, review states, comments and approvals. It also ships the
`bizmodel` command line (it runs `exec` and `check` from `@bizmodel/exec` too).

| Import | Use | `node:*` |
|---|---|---|
| `@bizmodel/collab` | `contentHash`, `diffModels`, `analyzeImpact`, `regress`, `mergeModels`, review rules (`can`, `approvalBlockers`), record types | never |
| `@bizmodel/collab/node` | `Repository` (the folder store), `readModelFiles`, the CLI `main` | yes |

## Command line (local single-user mode)

`<project>` is a project folder (its main model) or a draft folder
(`<project>/versions/drafts/<draft-id>`), which selects that draft. `<ref>` is `main`, `v<N>`,
`latest` or a draft id. The person running it acts as owner; `--user` (or `BIZMODEL_USER`) names
them in the records. `--json` prints the same objects the server returns.

```
bizmodel version list <project>                      approved versions, main model, drafts
bizmodel version hash <project> [--target <ref>]     the content hash of a revision
bizmodel version draft <project> [--from <version>] [--title <text>]
bizmodel version diff <project> <from> <to>
bizmodel version approve <project> --hash <sha256> [--target <ref>] [--feedback <text>]
bizmodel version restore <project> <version> [--force]
bizmodel version merge <project> <version> [--take <id>=ours|theirs]...
bizmodel impact <project> [--against <version>]
bizmodel regress <project> [--against <version>] [--all]     exit 1 when a scenario regressed
bizmodel review status <project> [--target <ref>] [--set draft|under-review] [--note <text>]
bizmodel review comment <project> [--on <id> | --on <process-id>#<element-id>] [--change-request] <text>
bizmodel review request-changes <project> --hash <sha256> --feedback <text>
```

In this repository: `node packages/collab/bin/bizmodel.js …` (after `npm run build`). The demo of
POC steps 7–10 is `examples/poc-business/collab-demo.sh`.

Rules worth knowing:
- An approval names the exact revision (`--hash`); it is refused when the content changed since,
  when it is not under review, or when `validateProject` finds errors. Warnings are recorded.
- `restore` refuses to drop main-model content that is in no approved version (`--force` to do it).
- `merge` refuses on conflicts and writes nothing; `--take <id>=ours|theirs` settles each one.
- Exit codes: 0 ok; 1 refused, regressions, conflicts; 2 usage errors.

## Library

```ts
import { Repository } from '@bizmodel/collab/node';
const repo = await Repository.open('examples/poc-business/shop');
const impact = await repo.impact('draft-…');            // against the draft's base version
const report = await repo.regress('draft-…');
await repo.approve({ name: 'rita', role: 'reviewer' }, 'draft-…', hash, 'ok');
```

Every method validates its inputs (refs, paths, ids) before touching the file system, and throws
`CollabError` with a `code` (`E-INPUT`, `E-NOT-FOUND`, `E-IMMUTABLE`, `E-STATE`,
`E-HASH-MISMATCH`, `E-VALIDATION`, `E-CONFLICT`, `E-DIRTY`, `E-TAMPERED`) and an HTTP `status`.
