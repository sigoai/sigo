#!/usr/bin/env bash
set -euo pipefail

version=$1
artifact_dir=$2
repo=${GITHUB_REPOSITORY:?}
tag=${GITHUB_REF_NAME:?}
commit=${RELEASE_COMMIT:?}
dmg="Sigo-$version-macos-aarch64.dmg"
script_dir=$(cd "$(dirname "$0")" && pwd)
repo_root=$(cd "$script_dir/../../.." && pwd)
evidence=${IDLE_EVIDENCE_PATH:?Missing signed-candidate idle/recovery evidence path}
limits=${IDLE_LIMITS_PATH:?Missing signed-candidate idle/recovery release limits path}

# Refuse to touch GitHub Releases before the signed-candidate evidence passes (ADR-0093).
node "$repo_root/tooling/bench/desktop-nsh/release-evidence.mjs" verify \
  --evidence "$evidence" \
  --policy "$limits" \
  --commit "$commit" \
  --version "$version" \
  --archive "$artifact_dir/Sigo-$version-macos-aarch64.tar.gz"

[[ "$tag" == "desktop-v$version" ]]
[[ "$(gh api "repos/$repo/commits/refs/tags/$tag" --jq .sha)" == "$commit" ]]

releases=$(gh api --paginate --slurp "repos/$repo/releases?per_page=100")
latest=$(jq -r '[.[][] | select(.draft == false and .prerelease == false)
  | .tag_name | select(test("^desktop-v[0-9]+\\.[0-9]+\\.[0-9]+$"))]
  | sort_by(ltrimstr("desktop-v") | split(".") | map([length, .])) | last // ""' <<< "$releases")
node --input-type=module - "$latest" "$version" "$tag" "$commit" "$artifact_dir" <<'JS'
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
const [latest, version, tag, commit, directory] = process.argv.slice(2);
const current = /^desktop-v(\d+)\.(\d+)\.(\d+)$/.exec(latest);
if (current) {
  const proposed = version.split(".").map(BigInt);
  for (const [index, part] of current.slice(1).map(BigInt).entries()) {
    if (part > proposed[index]) throw new Error(`Public Desktop release ${latest} is newer than ${tag}.`);
    if (part < proposed[index]) break;
  }
}
const manifest = JSON.parse(readFileSync(join(directory, "release-manifest.json"), "utf8"));
if (manifest.version !== version || manifest.tag !== tag || manifest.commit !== commit) {
  throw new Error("Package manifest identity does not match the protected tag.");
}
for (const extension of ["dmg", "tar.gz", "tar.gz.sha256"]) {
  const name = `Sigo-${version}-macos-aarch64.${extension}`;
  const file = manifest.files.find((item) => item.name === name);
  const bytes = readFileSync(join(directory, name));
  if (file?.size !== bytes.length || file.sha256 !== createHash("sha256").update(bytes).digest("hex")) {
    throw new Error(`Package integrity verification failed: ${name}`);
  }
}
JS

work_dir=$(mktemp -d)
trap 'rm -rf -- "$work_dir"' EXIT
(cd "$artifact_dir" && sha256sum "$dmg") > "$work_dir/SHA256SUMS"
cat > "$work_dir/notes.md" <<'NOTES'
Sigo Desktop for Apple Silicon Macs running macOS 14 or later.

Download the signed and notarized DMG below. Install herdr-core separately if it is not already installed.

Sigo Desktop, the `sigo` command line, the Web app and the Sigo Service go out together. When a release changes how Workspaces sync, as Task comments do (sync contract 3), an older version stops syncing and asks for an update. What it had synced can still be read in the app. Update every computer, and run `sigo update` for the command line. A self-hosted Service has to be updated too.

Changes that an older version never sent are not sent later. Nothing is lost: the app offers to copy them, and `sigo workspace unsent` shows them in the command line. Go online once before you update to have them sent.
NOTES

release=$(jq -c --arg tag "$tag" '[.[][] | select(.tag_name == $tag)] | first // empty' <<< "$releases")
if [[ -z "$release" ]]; then
  gh release create "$tag" --repo "$repo" --verify-tag --draft \
    --title "Sigo Desktop $version" --notes-file "$work_dir/notes.md"
  release='{"draft":true,"assets":[]}'
fi

for asset in "$dmg" SHA256SUMS release-manifest.json; do
  source="$artifact_dir/$asset"
  if [[ "$asset" == SHA256SUMS ]]; then source="$work_dir/$asset"; fi
  digest="sha256:$(sha256sum "$source" | cut -d' ' -f1)"
  existing=$(jq -c --arg name "$asset" '.assets[] | select(.name == $name)' <<< "$release")
  if [[ -z "$existing" ]] && jq -e '.draft' <<< "$release" >/dev/null; then
    gh release upload "$tag" "$source" --repo "$repo"
  elif [[ -z "$existing" ]] || ! jq -e --arg digest "$digest" '.state == "uploaded" and .digest == $digest' <<< "$existing" >/dev/null; then
    echo "GitHub Release asset differs from the verified package: $asset" >&2
    exit 1
  fi
done

release=$(gh api --paginate --slurp "repos/$repo/releases?per_page=100" |
  jq -ce --arg tag "$tag" '[.[][] | select(.tag_name == $tag)] | first')
for asset in "$dmg" SHA256SUMS release-manifest.json; do
  source="$artifact_dir/$asset"
  if [[ "$asset" == SHA256SUMS ]]; then source="$work_dir/$asset"; fi
  digest="sha256:$(sha256sum "$source" | cut -d' ' -f1)"
  jq -e --arg name "$asset" --arg digest "$digest" \
    'any(.assets[]; .name == $name and .state == "uploaded" and .digest == $digest)' <<< "$release" >/dev/null
done

if jq -e '.draft' <<< "$release" >/dev/null; then
  gh release edit "$tag" --repo "$repo" --draft=false --latest
elif [[ "$(gh api "repos/$repo/releases/latest" --jq .tag_name)" != "$tag" ]]; then
  gh release edit "$tag" --repo "$repo" --latest
fi

[[ "$(gh api "repos/$repo/releases/latest" --jq .tag_name)" == "$tag" ]]
curl -fsSL --range 0-0 --max-time 60 --output /dev/null \
  "https://github.com/$repo/releases/download/$tag/$dmg"
