# ADR-0006 — Versions, drafts, impact and approvals

Status: accepted (Phase 4, 1 Dec 2026). Implements EXT-09, EXT-10 and EXT-11 (minimal).

**Context.** The product needs incremental modelling: approve an MVP model, change it in drafts,
see what a change affects and how the approved scenarios behave after it, review and approve the
exact revision, keep every approved version unchanged, restore one, and merge approved changes
into the main model. It must work for one person on a folder (no server) and, optionally, for a
small team on a self-hosted server. `REPOSITORY_CONTRACT.md` fixes the project layout, the
reserved names and object identity.

**Decision.**

1. **The canonical model and its hash.** A version is the set of files that define behaviour:
   `lila-project.json`, every `processes/<slug>/*.bpmn` (or a version 1 `model.bpmn`) and every
   `catalog/<type>/<id>.json`. Its identity is SHA-256 over `path \n length \n bytes \n` of those
   files in path order (`packages/collab/src/canonical.ts`). Bytes, not parsed JSON: two revisions
   are the same version only if they are byte-identical, and nothing is reformatted. DES scenario
   files, runs, golden traces and outlines are not part of a version.
2. **Approved versions are immutable.** Approving writes a snapshot copy of the canonical files,
   read-only (0444), plus a record with the hash, the parent version and each file's SHA-256. There
   is no operation that writes into a version; the store refuses every write to `v<N>`, to a draft
   once approved, and to the main model (which changes only by merge or restore). A snapshot
   whose hash no longer matches its record (edited behind the tool) is reported as changed and is
   never used (`E-TAMPERED`). Changing approved behaviour means a new draft.
3. **Storage layout: a new top-level `versions/` folder in the project.**

   ```
   versions/main.json                    review state and history of the main model
   versions/approved/v<N>/               canonical files of version N (read-only)
   versions/approved/v<N>.json           version record
   versions/drafts/<draft-id>/           a draft: a complete, editable project folder
   versions/drafts/<draft-id>.json       draft record (base version, review state, history)
   versions/comments/<comment-id>.json   a comment or change request
   versions/approvals/<approval-id>.json an approval or request for changes
   versions/reports/<sha256>.json        validation reports referenced by approvals
   ```

   Why here and why this name. `REPOSITORY_CONTRACT.md` § 1.1 reserves `maps/`, `analysis/`,
   `dashboards/`, `records/` and `processes/<slug>/process.json` for later contracts, and § 1.4
   says a version 3 reader keeps unknown top-level entries byte for byte (and reports them as "not
   understood by this version"). `versions/` is not reserved, so it collides with nothing; it is
   written only into version 3 projects (business projects already are); and § 1.4's preservation
   rule is exactly what lets a later phase add a folder without a new manifest version. `records/`
   was not used: ADR-029 gives it to quality records (audits, CAPA) with their own future schema.
   One file per comment and per approval keeps git merges and concurrent edits apart (ADR-029's
   rule for catalog objects). A draft is a full project folder so every existing tool works on it
   unchanged (`bizmodel check versions/drafts/<id>`, the editor, git). `readProjectFiles` in
   `@bizmodel/exec/node` now skips a top-level `versions/` so the main model never reads snapshot
   or draft files. Today's upstream writers follow what § 1.4 describes for them: a folder
   save leaves foreign files alone, so `versions/` survives; a `.lila` archive drops unknown
   entries, so an archive does not carry the history (share the folder, or git, for that).
4. **Stable ids are the only keys.** Diff and merge split a model into units: a catalog object by
   its id, a process by its manifest `processes[].id` (entry plus BPMN file), and the rest of the
   manifest (`packages/collab/src/units.ts`). A rename changes the name, or the slug and folder,
   of the same unit, so it is reported as a rename and merges as an edit. Inside a BPMN, nodes and
   flows are compared by element id. A change to the diagram only (layout) is marked as such.
5. **Impact = reverse closure over a reference graph** (`graph.ts`, `impact.ts`). Edges "A uses
   B": rule expressions (`@rule-x`, `@entity-x`, including across modules), entity references and
   validations, machine entities and guards, everything a process binding names (actions, flow
   conditions, called processes), BPMN call activities (`calledElement`), a process's own binding,
   scenarios' processes and initial records. Pass 1 follows these from the changed objects. Pass 2
   follows data: an affected process that writes an entity (create, update, delete, transition)
   makes that entity's *records* affected, and so the rules, bindings, processes and scenarios that
   read it (never the entity's definition or its machine). Every item carries the path that reached
   it and whether it is changed, direct (uses a changed object) or indirect. Broken references and
   incompatible contracts come from `validateProject` (structural checks), marked new when the
   base does not have them. Both graphs (base and head) count, so removed objects still reach their
   former users.
6. **Regression = re-run the base's scenarios on the head.** The scenarios of affected processes
   (or all, on request) run on both models with `checkScenario`; per scenario the report gives the
   outcome, failure code, expectation result, visited path, final case and store before and after.
   A regression is a scenario that met its expectation before and does not now, or was removed. A
   deliberate behaviour change is made by editing the scenario's expectation in the draft, which
   the report shows as "expectation edited".
7. **Three-way merge by unit** (`merge.ts`). Base = the version the approved version was drafted
   from; ours = the main model; theirs = the approved version. One-sided changes merge; identical
   changes merge; the same unit changed differently (or changed on one side and removed on the
   other) is a conflict: reported, nothing is written, until each conflict is given an explicit
   resolution (`ours` or `theirs`). When the main model has not changed since the base, the merge
   is a fast-forward and the main model becomes byte-identical to the approved version. Untouched
   files keep their bytes; the manifest is rebuilt only when both sides changed it.
8. **Review states and approvals.** A draft or the main model is `draft` → `under-review` →
   `approved`. A state is recorded with the content hash it was set for; if the content changes
   afterwards, the effective state is `draft` again. Approval needs: the exact content hash the
   reviewer saw (it must still be the current content), status under review, and a full
   `validateProject` with **no errors** (warnings allowed and recorded). The approval record keeps
   the hash, the version created, approver, role, time, feedback, the validation summary (counts
   per code, the bounded-exploration label) and the SHA-256 of the full report, which is stored.
   Requesting changes records the same and returns the target to `draft`. Comments and change
   requests are attached to a stable id (a catalog object, a process, or a process + element id),
   checked to exist, with author, time and the revision they were made on.
9. **One implementation, two front ends.** `Repository` (`@bizmodel/collab/node`) does every
   operation on a project folder. The `bizmodel` CLI (local single-user mode, acting as owner) and
   the optional server (`packages/server`) both call it; the server adds only authentication, the
   role check and HTTP. The server uses Node built-ins only: `node:http`, scrypt password hashes
   (N=16384, r=8, p=1), HMAC-SHA256 signed session cookies (HttpOnly, SameSite=Strict, 12 h,
   revoked on logout), users in `users.json`, projects as folders under `projects/`. No database:
   the plan's SQLite is not needed for this size, and a folder is the server's lossless export
   (ADR-029).
10. **Roles.** owner: everything, including users and projects. editor: create and change drafts,
    submit for review, comment, merge, restore. reviewer: comment, approve, request changes. **An
    editor cannot approve** (separation of duties: whoever changes a draft is not whoever approves
    it); the owner can. Nobody can change an approved version: no role has such an operation.

**Consequences.** Versions are plain folders: git still works, diffs are readable, and a project
can be inspected without the tool. Snapshots cost disk (a full copy per version; the POC shop's
model is 82 KB in 66 files); content-addressed deduplication can come later without changing the identity (the
hash). The bounded exploration in validation makes approval take about a second on the POC.
Locking is per process (one server process); two servers on one data folder are not supported.
Not done: per-project roles, e-mail, password reset, real-time editing, CRDT, merging inside one
object (two edits of one rule always conflict), SQLite.
