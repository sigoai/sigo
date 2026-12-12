#!/bin/sh
# Validates that a dogfood exploratory testing report satisfies the delivery contract.
# Usage: sh .agents/skills/dogfood/references/report-check.sh <report.md>
# Exit code 0 means structure is complete and all listed evidence paths exist; non-zero prints missing items.
set -eu

report=${1:?usage: report-check.sh <report.md>}
if [ ! -f "$report" ]; then
  echo "missing: $report"
  exit 1
fi

failed=0
missing() {
  echo "missing: $1"
  failed=1
}

for heading in '## Verdict' '## Scope' '## Environment' '## Findings' '## Evidence' '## Cleanup' '## Unverified'; do
  grep -qxF "$heading" "$report" || missing "$heading"
done

grep -Eq '^Verdict: (Pass|Fail|Partial)$' "$report" ||
  missing 'Verdict: (Pass|Fail|Partial) on its own line'

grep -Eq '^- git HEAD: [0-9a-f]{40}$' "$report" ||
  missing '- git HEAD: <40-char sha>'
grep -Eq '^- hc: [0-9]+\.[0-9]+\.[0-9]+$' "$report" ||
  missing '- hc: <x.y.z>'
grep -Eq '^- Host daemon: https?://' "$report" ||
  missing '- Host daemon: <origin>'
grep -Eq '^- core socket: /' "$report" ||
  missing '- core socket: <absolute path>'
grep -Eq '^- Platform: .+' "$report" || missing '- Platform: <Web / iOS / Android / device>'

for label in 'Known Incomplete' 'Real Issue' 'Unverified'; do
  if ! grep -q "^- \[$label\] " "$report"; then
    missing "- [$label] <item, or None>"
  fi
done

evidence=$(
  awk '/^## Evidence$/{found=1; next} /^## /{found=0} found' "$report" |
    grep -E '^- /' || true
)
if [ -z "$evidence" ]; then
  missing '## Evidence must contain at least one "- /absolute/path"'
else
  tmp=$(mktemp "${TMPDIR:-/tmp}/dogfood-report-check.XXXXXX")
  trap 'rm -f "$tmp"' EXIT HUP INT TERM
  printf '%s\n' "$evidence" | while IFS= read -r line; do
    path=${line#- }
    [ -e "$path" ] || printf 'missing: evidence path does not exist: %s\n' "$path"
  done > "$tmp"
  if [ -s "$tmp" ]; then
    cat "$tmp"
    failed=1
  fi
fi

cleanup=$(
  awk '/^## Cleanup$/{found=1; next} /^## /{found=0} found' "$report" |
    grep -v '^[[:space:]]*$' || true
)
[ -n "$cleanup" ] || missing '## Cleanup must document released resources'

if [ "$failed" -ne 0 ]; then
  exit 1
fi
echo "ok: $report"
