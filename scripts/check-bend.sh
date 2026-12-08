#!/usr/bin/env bash
set -euo pipefail
root=$(cd -- "$(dirname -- "$0")/.." && pwd)
bend=$(command -v "${BEND_BIN:-bend}") || { echo "Bend 2.0.39 is required (set BEND_BIN)." >&2; exit 1; }
bend=$(realpath "$bend")
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
if [[ "${1:-}" == --verdict ]]; then proof_flag=--verdict; else proof_flag=--check-only; fi
for suite in autoresponse nambot; do
  path="$root/src/bend/$suite"; safe="$tmp/$suite/safe"; bad="$tmp/$suite/bad"
  mkdir -p "$safe" "$bad"
  for dir in "$safe" "$bad"; do cp "$path"/{Policy,LAWS,PROOF}.bend "$dir/"; done
  echo "Checking $suite ($proof_flag)"
  (cd "$safe"; "$bend" PROOF.bend "$proof_flag") >"$safe/accepted.log" 2>&1 || { cat "$safe/accepted.log"; exit 1; }
  cat "$safe/accepted.log"
  grep -q "^ALL PROOFS CHECK" "$safe/accepted.log"
  (cd "$safe"; "$bend" Policy.bend -o Policy.mjs)
  cmp "$safe/Policy.mjs" "$path/Policy.mjs" || { echo "Stale output in $path; rebuild with Bend 2.0.39." >&2; exit 1; }
  if [[ "$suite" == autoresponse ]]; then
    sed '0,/^      Ignore{}$/s//      Reply{}/' "$path/Policy.bend" > "$bad/Policy.bend"
    law=nonhuman_is_silent
  else
    sed '/case OtherUser{}:/{n;s/Deny{}/Permit{}/;}' "$path/Policy.bend" > "$bad/Policy.bend"
    law=ordinary_nonowner_denied
  fi
  if (cd "$bad"; "$bend" PROOF.bend --check-only) >"$bad/rejected.log" 2>&1; then
    echo "$suite unexpectedly accepted a broken safety guard." >&2; exit 1
  fi
  grep -q "SOME PROOFS FAIL" "$bad/rejected.log" && grep -q "$law" "$bad/rejected.log" || { cat "$bad/rejected.log"; exit 1; }
  echo "Compiled module matches; broken guard rejected ($law)."
done
