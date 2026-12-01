#!/usr/bin/env bash
# POC steps 7-10 (Phase 4, incremental collaboration) on a temporary copy of the shop, in local
# single-user mode (no server). Run from the repository root after `npm run build`:
#
#   bash examples/poc-business/collab-demo.sh
#
# Nothing in examples/ is changed: the demo works on a copy and deletes it at the end
# (KEEP=1 keeps it and prints where it is).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../.." && pwd)"
work="$(mktemp -d)"
[ "${KEEP:-}" = 1 ] || trap 'rm -rf "$work"' EXIT
shop="$work/shop"
cp -r "$here/shop" "$shop"
change="$here/changes/suspended-cannot-publish"
bizmodel() { node "$root/packages/collab/bin/bizmodel.js" "$@"; }
step() { printf '\n\033[1m== %s\033[0m\n' "$*"; }

step "7. The client approves the shop model as v1 (the MVP)"
bizmodel review status "$shop" --set under-review --user editor >/dev/null
bizmodel version approve "$shop" --hash "$(bizmodel version hash "$shop")" --user client --feedback "MVP accepted"

step "8. New requirement in a draft: suspended users cannot publish products"
draft_json="$(bizmodel version draft "$shop" --title "Suspended users cannot publish products" --user editor --json)"
draft="$(node -e 'const d = JSON.parse(process.argv[1]); console.log(d.path)' "$draft_json")"
echo "draft folder: ${draft#"$work/"}"
bizmodel review comment "$draft" --on process-publish-product#checkOwner --change-request --user client "Suspended users cannot publish products; they may keep preparing them."
cp -r "$change/step-1/." "$draft/"
bizmodel version diff "$shop" v1 "$(basename "$draft")"

step "9. Impact of the draft against v1"
bizmodel impact "$draft"

step "10. Regression: the approved scenarios re-run on the draft"
bizmodel regress "$draft" || echo "(exit $?: regressions found)"

step "Approval is refused while validation has errors"
bizmodel review status "$draft" --set under-review --user editor >/dev/null
bizmodel version approve "$draft" --hash "$(bizmodel version hash "$draft")" --user client || echo "(exit $?: refused)"
bizmodel review request-changes "$draft" --hash "$(bizmodel version hash "$draft")" --user client \
  --feedback "Suspended sellers may now create drafts: update the scenario's expected outcome."

step "The editor accepts the new behaviour on purpose (expected outcome updated); regression is clean"
cp -r "$change/step-2/." "$draft/"
bizmodel regress "$draft" | tail -n 1
bizmodel review status "$draft" --set under-review --user editor >/dev/null
bizmodel version approve "$draft" --hash "$(bizmodel version hash "$draft")" --user client --feedback "Accepted"

step "v1 is unchanged byte for byte"
diff -r "$here/shop/catalog" "$shop/versions/approved/v1/catalog" && echo "versions/approved/v1/catalog == examples/poc-business/shop/catalog"
diff -r "$here/shop/processes" "$shop/versions/approved/v1/processes" && echo "versions/approved/v1/processes == examples/poc-business/shop/processes"
( echo x >> "$shop/versions/approved/v1/lila-project.json" ) 2>/dev/null || echo "writing into v1 is refused by the file system (read-only files)"

step "Merge v2 into the main model, then restore v1"
bizmodel version merge "$shop" v2
bizmodel version restore "$shop" v1
diff -r "$here/shop/catalog" "$shop/catalog" && echo "main catalog == v1 again"

step "Versions and approval history"
bizmodel version list "$shop" | sed -n '1,3p'
bizmodel review status "$shop" --target "$(basename "$draft")" | sed -n '/Comments/,$p'
[ "${KEEP:-}" = 1 ] && echo "kept: $work"
exit 0
