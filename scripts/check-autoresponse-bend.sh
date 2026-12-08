#!/usr/bin/env bash
set -euo pipefail
root=$(cd -- "$(dirname -- "$0")/.." && pwd)
bend=$(command -v "${BEND_BIN:-bend}") || { echo "Bend 2.0.39 is required (set BEND_BIN)." >&2; exit 1; }
bend=$(realpath "$bend")
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
path="$root/src/bend/autoresponse"
mkdir "$tmp/safe" "$tmp/mutated"
for dest in "$tmp/safe" "$tmp/mutated"; do cp "$path"/{Policy,LAWS,PROOF}.bend "$dest/"; done
if [[ "${1:-}" == --verdict ]]; then proof_flag=--verdict; else proof_flag=--check-only; fi
(cd "$tmp/safe"; "$bend" PROOF.bend "$proof_flag" > "$tmp/accepted.log" 2>&1) || { cat "$tmp/accepted.log"; exit 1; }
cat "$tmp/accepted.log"
grep -q "^ALL PROOFS CHECK" "$tmp/accepted.log"
(cd "$tmp/safe"; "$bend" Policy.bend -o Policy.mjs)
cmp "$tmp/safe/Policy.mjs" "$path/Policy.mjs" || { echo "Bend output is stale; rebuild Policy.mjs with Bend 2.0.39." >&2; exit 1; }
sed '0,/^      Ignore{}$/s//      Reply{}/' "$path/Policy.bend" > "$tmp/mutated/Policy.bend"
if (cd "$tmp/mutated"; "$bend" PROOF.bend --check-only > "$tmp/rejected.log" 2>&1); then
  echo "Bend unexpectedly accepted a policy that replies to bots." >&2; exit 1
fi
grep -q "SOME PROOFS FAIL" "$tmp/rejected.log" && grep -q "nonhuman_is_silent" "$tmp/rejected.log" || { cat "$tmp/rejected.log"; exit 1; }
echo "Verified compiled policy and rejected the intentionally broken bot guard."
