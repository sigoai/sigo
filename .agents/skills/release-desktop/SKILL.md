---
name: release-desktop
description: Publish a stable Sigo Desktop release through GitHub Actions. Use when a maintainer asks to ship Desktop, optionally with a version, or to resume a tagged Desktop release.
---

# Release Sigo Desktop

`$release-desktop` increments the patch of the highest published stable Desktop version. `$release-desktop 0.2.0` selects that exact version. An explicit request to release authorizes the normal tag push. Treat plans, status requests, and preview requests as read-only with respect to release tags.

## Select the release

From the Sigo checkout, use the repository's Node version in `.nvmrc` and an authenticated GitHub CLI.

```sh
node .agents/skills/release-desktop/scripts/preflight.mjs
node .agents/skills/release-desktop/scripts/preflight.mjs 0.2.0
```

Run only the command that matches the invocation. The helper reads `sigoai/sigo` and reports the exact version, tag, and state.

- `published` means verify the existing Release and return its links.
- `existing-tag` means continue with that tag and commit. Use the matching GitHub Actions run and reuse the tag for retries.
- `waiting-for-ci` means wait for the selected commit's `ci-ok` job from a push to `main`. Inspect that job when the overall workflow is red. Cloudflare promotion is a separate job. If the gate fails persistently or there is no eligible run, report the blocker. Keep the selected version and commit while monitoring. If remote `main` advances, reevaluate before switching to another commit.
- `ready` means announce the selected version and commit, then fetch and tag the verified commit. The tag supplies the packaged version on every platform. Leave manifest versions out of the release procedure.

## Push and monitor

For a new remote tag, verify that both fetch and push URLs for `origin` point to `sigoai/sigo`. Recheck the selected version with the helper immediately before pushing. If the remote tag appeared, resume only when it resolves to the selected commit. If the preflight now selects a different commit or reports a conflict, resolve the discrepancy before proceeding. Substitute the verified version, tag, and commit below.

```sh
(
  set -eu
  git fetch origin main
  git merge-base --is-ancestor "$commit" FETCH_HEAD
  ref="refs/tags/$tag"
  if git show-ref --verify --quiet "$ref"; then
    if [ "$(git cat-file -t "$ref")" != tag ] ||
      [ "$(git rev-parse "$ref^{commit}")" != "$commit" ]; then
      echo "Local tag differs from the verified release tag: $ref" >&2
      exit 1
    fi
  else
    git tag -a "$tag" "$commit" -m "Sigo Desktop $version"
  fi
  git push --no-follow-tags origin "$ref:$ref"
)
```

If the push is rejected because a concurrent push created the remote tag, resolve it and resume if it points to the selected commit. If the tag points elsewhere, report the conflict. Changes to tags, protection rules, release checks, or the publication route require separate approval.

Find the exact tagged run after GitHub registers the push.

```sh
gh run list --repo sigoai/sigo --workflow desktop-package.yml --event push --branch "$tag" --commit "$commit"
```

Poll through queued and in-progress states and report meaningful stage changes. Read the failed job and retry recoverable CI failures on the same tag. Read the [Desktop release workflow](../../../.github/workflows/desktop-package.yml) at the tagged commit and use the [release policy](../../../docs/adr/0043-desktop-release-publication.md) for context. Load [package-desktop](../package-desktop/SKILL.md) for macOS installer diagnostics. If the same failure recurs or publication was skipped, report the exact job and outcome. Keep the normal checks in place.

## Verify the public Release

```sh
gh api "repos/sigoai/sigo/commits/refs/tags/$tag" --jq .sha
gh release view "$tag" --repo sigoai/sigo --json isDraft,isImmutable,assets,url
```

Use [the target list](../../../.github/desktop-targets.json) at the resolved commit. Confirm the Release is published and immutable, each declared installer has state `uploaded`, and its `digest` matches the corresponding entry in the published `SHA256SUMS`. Check the download links. For a new release, confirm the tag workflow passed the declared platform checks, including macOS signature and notarization checks and Linux provenance when selected.

For a published release whose tagged commit predates the target list, cross-check the published installers and `SHA256SUMS` against the release notes and any documented historical installer set. Return its downloads with any unavailable historical evidence noted. A new release still requires its tagged target list and workflow evidence.

Return the version, public Release link, installer links, workflow link, and any verification limitations. A queued run, preview artifact, or draft Release is still in progress.
