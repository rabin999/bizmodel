# @bizmodel/server

An optional, small, self-hosted collaboration server (ADR-0006): users with roles, signed session
cookies, projects as folders, and a JSON API over `@bizmodel/collab`'s `Repository` — the same
code the `bizmodel` CLI runs. Node built-ins only (`node:http`, `node:crypto`); no database, no
external service. Local single-user mode (the CLI on a folder) does not need it.

```
BIZMODEL_PASSWORD='a long password' node packages/server/bin/bizmodel-server.js init ./data --email owner@example.com
BIZMODEL_PASSWORD='another long one' node packages/server/bin/bizmodel-server.js add-user ./data --email rita@example.com --role reviewer
node packages/server/bin/bizmodel-server.js serve ./data --port 8787 --host 127.0.0.1
```

Put it behind HTTPS (a reverse proxy) for anything but localhost, and pass `--secure-cookie`.

Data folder: `secret.key` (HMAC key, 0600), `users.json` (scrypt hashes, 0600), `projects/<name>/`
(each a project folder with its own `versions/`).

## Roles

| | owner | editor | reviewer |
|---|---|---|---|
| read, comment | ✓ | ✓ | ✓ |
| create and change drafts, submit for review | ✓ | ✓ | |
| merge, restore | ✓ | ✓ | |
| approve, request changes | ✓ | | ✓ |
| users, projects | ✓ | | |

Editors cannot approve (separation of duties). Nobody can change an approved version.

## API (JSON; every endpoint except login/logout needs the session cookie)

| Method and path | Body / query | Does |
|---|---|---|
| `POST /api/login` | `{ email, password }` | sets `bm_session` (HttpOnly, SameSite=Strict, 12 h) |
| `POST /api/logout` | | revokes the session |
| `GET /api/me` | | the current user |
| `GET/POST /api/users` | `{ email, name, role, password }` | owner only |
| `GET/POST /api/projects` | `{ name, files: { path: text } }` | list; create (owner) |
| `GET /api/projects/:p/versions` | | `version list` |
| `POST /api/projects/:p/drafts` | `{ from?, title? }` | `version draft` |
| `GET /api/projects/:p/targets/:ref` | | state, comments, approvals (`review status`) |
| `GET /api/projects/:p/targets/:ref/files` | | the revision's files and hash |
| `GET /api/projects/:p/targets/:ref/validation` | | full validation of the revision |
| `PUT/DELETE /api/projects/:p/targets/:ref/files` | `{ path, text? }` | change a draft (409 for versions and main) |
| `POST /api/projects/:p/targets/:ref/status` | `{ status: draft\|under-review, note? }` | |
| `GET/POST /api/projects/:p/targets/:ref/comments` | `{ anchor: { object? process? element? }, text, kind? }` | |
| `POST /api/projects/:p/targets/:ref/approve` | `{ hash, feedback? }` | `version approve` |
| `POST /api/projects/:p/targets/:ref/request-changes` | `{ hash, feedback }` | |
| `GET /api/projects/:p/approvals` | | approval history |
| `GET /api/projects/:p/diff` | `?from=&to=` | `version diff` |
| `GET /api/projects/:p/impact` | `?target=&against=` | `impact` |
| `GET /api/projects/:p/regress` | `?target=&against=&all=1` | `regress` |
| `POST /api/projects/:p/restore` | `{ version, force? }` | `version restore` |
| `POST /api/projects/:p/merge` | `{ version, resolutions? }` | `version merge` |

Errors are `{ error: <code>, message, details? }` with 400 (bad input, malformed JSON), 401 (no or
bad session), 403 (role), 404, 409 (immutable, state, hash mismatch, conflict), 413, 415 (not
JSON), 422 (validation errors block approval), 429 (too many failed logins).
