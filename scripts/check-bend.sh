#!/usr/bin/env bash
set -euo pipefail
root=$(cd -- "$(dirname -- "$0")/.." && pwd)
bend=$(command -v "${BEND_BIN:-bend}") || { echo "Bend 2.0.39 is required (set BEND_BIN)." >&2; exit 1; }
bend=$(realpath "$bend")
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
if [[ "${1:-}" == --verdict ]]; then proof_flag=--verdict; else proof_flag=--check-only; fi

# Copy the whole tree so feature policies can import shared Bend types.
cp -R "$root/src/bend" "$tmp/safe"
cp -R "$root/src/bend" "$tmp/bad"
for proof in "$tmp/safe"/*/PROOF.bend; do
  path=$(dirname -- "$proof")
  suite=$(basename -- "$path")
  echo "Checking $suite ($proof_flag)"
  (cd "$path"; "$bend" PROOF.bend "$proof_flag") >"$path/accepted.log" 2>&1 || { cat "$path/accepted.log"; exit 1; }
  cat "$path/accepted.log"
  grep -q "^ALL PROOFS CHECK" "$path/accepted.log"
  (cd "$path"; "$bend" Policy.bend -o Policy.mjs)
  cmp "$path/Policy.mjs" "$root/src/bend/$suite/Policy.mjs" || {
    echo "Stale compiled output for $suite; rebuild with Bend 2.0.39." >&2
    exit 1
  }
  echo "Compiled module matches ($suite)."
done

check_rejection() {
  local suite=$1 law=$2
  local path="$tmp/bad/$suite"
  if (cd "$path"; "$bend" PROOF.bend --check-only) >"$path/rejected.log" 2>&1; then
    echo "$suite unexpectedly accepted a broken safety guard." >&2
    exit 1
  fi
  grep -q "SOME PROOFS FAIL" "$path/rejected.log" && grep -q "$law" "$path/rejected.log" || {
    cat "$path/rejected.log"; exit 1;
  }
  echo "Broken guard rejected ($law)."
}

sed -i '0,/^      Ignore{}$/s//      Reply{}/' "$tmp/bad/autoresponse/Policy.bend"
check_rejection autoresponse nonhuman_is_silent
sed -i '/case OtherUser{}:/{n;s/T\.Deny{}/T.Permit{}/;}' "$tmp/bad/commands/Policy.bend"
check_rejection commands ordinary_nonowner_denied
