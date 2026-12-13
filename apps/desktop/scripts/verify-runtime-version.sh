#!/usr/bin/env bash
# Fail packaging unless the bundled Host daemon runtime carries the Desktop release version (ADR-0066).
set -euo pipefail

runtime=${1:?Usage: verify-runtime-version.sh <runtime> <version>}
version=${2:?Usage: verify-runtime-version.sh <runtime> <version>}

reported=$("$runtime" version --json | node -e '
let input = "";
process.stdin.on("data", (chunk) => (input += chunk));
process.stdin.on("end", () => {
  const result = JSON.parse(input);
  if (result.type !== "version" || result.signed !== true) process.exit(1);
  process.stdout.write(result.version);
});
') || {
  echo "The bundled Host daemon runtime did not report a signed release version." >&2
  exit 1
}
if [[ "$reported" != "$version" ]]; then
  echo "The bundled Host daemon runtime is $reported, but this Desktop release is $version." >&2
  exit 1
fi
