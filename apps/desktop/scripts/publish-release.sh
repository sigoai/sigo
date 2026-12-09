#!/usr/bin/env bash
set -euo pipefail

version=${1:?Expected a Desktop version}
commit=${2:?Expected the source commit}
targets=${3:?Expected a comma-separated Desktop target list}
repository=${GITHUB_REPOSITORY:?Expected a GitHub repository}
tag="desktop-v$version"
if [[ ! "$version" =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]]; then
  echo "Invalid Desktop release version." >&2
  exit 1
fi

target_config="$(dirname "$0")/../../../.github/desktop-targets.json"
installer_names=$(jq -er --arg version "$version" --arg targets "$targets" '
  .targets as $known
  | ($targets | split(",")) as $selected
  | if ($selected | unique | length) != ($selected | length)
    then error("Expected unique Desktop targets")
    else $selected[] | . as $target | $known[$target] // error("Unknown Desktop target")
    end
  | "Sigo-\($version)-\(.platform)-\(.arch).\(.extension)"
' "$target_config")
installers=()
while IFS= read -r installer; do
  test -s "$installer"
  installers+=("$installer")
done <<< "$installer_names"
sha256sum "${installers[@]}" > SHA256SUMS
assets=("${installers[@]}" SHA256SUMS)

verify_tag() {
  local current
  current=$(gh api "repos/$repository/commits/refs/tags/$tag" --jq .sha)
  if [[ "$current" != "$commit" ]]; then
    echo "The remote tag does not resolve to the verified source commit." >&2
    return 1
  fi
}

verify_assets() {
  local actual expected
  actual=$(gh api --paginate "repos/$repository/releases/$1/assets?per_page=100" \
    --jq '.[] | [.name, .digest, .state] | @tsv' | LC_ALL=C sort)
  expected=$(sha256sum "${assets[@]}" | awk '{print $2 "\tsha256:" $1 "\tuploaded"}' | LC_ALL=C sort)
  if [[ "$expected" != "$actual" ]]; then
    echo "Release assets differ from the verified installer set." >&2
    diff -u <(printf '%s\n' "$expected") <(printf '%s\n' "$actual") || true
    return 1
  fi
}

verify_tag

# List releases so authenticated callers can also locate a draft from a failed attempt.
release=$(gh api --paginate "repos/$repository/releases?per_page=100" \
  --jq ".[] | select(.tag_name == \"$tag\") | [.id, .draft, .immutable] | @tsv")
if [[ -n "$release" ]]; then
  IFS=$'\t' read -r release_id draft immutable <<< "$release"
  if [[ "$draft" != true ]]; then
    test "$immutable" = true
    verify_assets "$release_id"
    exit 0
  fi
else
  notes=""
  if [[ ",$targets," == *,win-x64,* ]]; then
    notes="The Windows x64 installer is unsigned."
  fi
  if [[ ",$targets," == *,mac-arm64,* && ",$targets," == *,mac-x64,* ]]; then
    notes=${notes:+$notes$'\n\n'}"On macOS, download the \`arm64.dmg\` for Apple Silicon or the \`x64.dmg\` for Intel. Both are signed and notarized."
  elif [[ ",$targets," == *,mac-arm64,* ]]; then
    notes=${notes:+$notes$'\n\n'}"This release supports Apple Silicon Macs. An Intel Mac installer is unavailable for this version."
  fi
  gh release create "$tag" --repo "$repository" --draft --verify-tag \
    --title "Sigo Desktop $version" --notes "$notes" --generate-notes
  release_id=$(gh release view "$tag" --repo "$repository" --json databaseId --jq .databaseId)
fi

gh release upload "$tag" "${assets[@]}" --repo "$repository" --clobber
verify_assets "$release_id"
verify_tag
gh api --method PATCH "repos/$repository/releases/$release_id" -F draft=false -F prerelease=false \
  | jq -e '.draft == false and .immutable == true' >/dev/null
