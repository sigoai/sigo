#!/usr/bin/env bash
set -euo pipefail

version=${1:?Expected a Desktop version}
commit=${2:?Expected the source commit}
repository=${GITHUB_REPOSITORY:?Expected a GitHub repository}
tag="desktop-v$version"
if [[ ! "$version" =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]]; then
  echo "Invalid Desktop release version." >&2
  exit 1
fi

installers=(
  "Sigo-$version-mac-arm64.dmg"
  "Sigo-$version-mac-x64.dmg"
  "Sigo-$version-win-x64.unsigned.exe"
  "Sigo-$version-linux-arm64.AppImage"
  "Sigo-$version-linux-x64.AppImage"
)
for installer in "${installers[@]}"; do
  test -s "$installer"
done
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
  gh release create "$tag" --repo "$repository" --draft --verify-tag \
    --title "Sigo Desktop $version" --notes "The Windows x64 installer is unsigned." --generate-notes
  release_id=$(gh release view "$tag" --repo "$repository" --json databaseId --jq .databaseId)
fi

gh release upload "$tag" "${assets[@]}" --repo "$repository" --clobber
verify_assets "$release_id"
verify_tag
gh api --method PATCH "repos/$repository/releases/$release_id" -F draft=false -F prerelease=false \
  | jq -e '.draft == false and .immutable == true' >/dev/null
