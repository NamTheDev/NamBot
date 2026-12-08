#!/usr/bin/env bash
set -euo pipefail
root=$(cd -- "$(dirname -- "$0")/.." && pwd)
bend=$(command -v "${BEND_BIN:-bend}") || { echo "Bend 2.0.39 is required (set BEND_BIN)." >&2; exit 1; }
bend=$(realpath "$bend")
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
path="$root/src/bend/tictactoe"
mkdir "$tmp/safe" "$tmp/mutated"
for dest in "$tmp/safe" "$tmp/mutated"; do cp "$path"/{Rule,LAWS,PROOF}.bend "$dest/"; done
if [[ "${1:-}" == --verdict ]]; then proof_flag=--verdict; else proof_flag=--check-only; fi
(cd "$tmp/safe"; "$bend" PROOF.bend "$proof_flag" > "$tmp/accepted.log" 2>&1) || { cat "$tmp/accepted.log"; exit 1; }
cat "$tmp/accepted.log"
grep -q "^ALL PROOFS CHECK" "$tmp/accepted.log"
(cd "$tmp/safe"; "$bend" Rule.bend -o Rule.mjs)
cmp "$tmp/safe/Rule.mjs" "$path/Rule.mjs" || { echo "Bend output is stale; rebuild Rule.mjs with Bend 2.0.39." >&2; exit 1; }
sed '/case Cross{}:/{n;s/Cross{}/mark/;}' "$path/Rule.bend" > "$tmp/mutated/Rule.bend"
if (cd "$tmp/mutated"; "$bend" PROOF.bend --check-only > "$tmp/rejected.log" 2>&1); then
  echo "Bend unexpectedly accepted a rule that overwrites X" >&2; exit 1
fi
grep -q "SOME PROOFS FAIL" "$tmp/rejected.log" && grep -q "keeps_cross" "$tmp/rejected.log" || { cat "$tmp/rejected.log"; exit 1; }
echo "Verified compiled module and rejected the intentionally broken rule."
