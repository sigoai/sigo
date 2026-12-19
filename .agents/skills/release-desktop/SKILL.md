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
gh run list --repo sigoai/sigo --workflow desktop-nsh-package.yml --event push --branch "$tag" --commit "$commit"
```

Poll through queued and in-progress states and report meaningful stage changes. Read the failed job and retry recoverable CI failures on the same tag. Read the [Desktop release workflow](../../../.github/workflows/desktop-nsh-package.yml) at the tagged commit and use the [release policy](../../../docs/adr/0043-desktop-release-publication.md) for context. Load [package-desktop](../package-desktop/SKILL.md) for macOS installer diagnostics. If the same failure recurs or publication was skipped, report the exact job and outcome. Keep the normal checks in place.

## Verify the public Release

```sh
gh api "repos/sigoai/sigo/commits/refs/tags/$tag" --jq .sha
gh release view "$tag" --repo sigoai/sigo --json isDraft,isImmutable,assets,url
```

Use [the target list](../../../.github/desktop-targets.json) at the resolved commit. Confirm the Release is published and immutable, each declared installer has state `uploaded`, and its `digest` matches the corresponding entry in the published `SHA256SUMS`. Check the download links. For a new release, confirm the tag workflow passed the declared platform checks, including macOS signature and notarization checks and Linux provenance when selected.

For a published release whose tagged commit predates the target list, cross-check the published installers and `SHA256SUMS` against the release notes and any documented historical installer set. Return its downloads with any unavailable historical evidence noted. A new release still requires its tagged target list and workflow evidence.

Return the version, public Release link, installer links, workflow link, and any verification limitations. A queued run, preview artifact, or draft Release is still in progress.

## Auto-update feed (`updates.sigo.sh`)

Desktop in-app updates are served anonymously over HTTPS from Cloudflare R2 bucket `sigo-desktop-updates` bound to custom domain `https://updates.sigo.sh` (`minTLS: 1.2`). This feed is isolated from `sigo.sh`, `api.sigo.sh`, and `relay.sigo.sh` and requires no Account Service or Worker runtime.

### Infrastructure provisioning (`cf` CLI)

If recreating or auditing the bucket in the Sigo Cloudflare account:

```sh
cf r2 buckets create --name sigo-desktop-updates
cf r2 buckets domains custom create sigo-desktop-updates \
  --domain updates.sigo.sh \
  --zone-id <sigo.sh-zone-id> \
  --enabled \
  --min-tls 1.2
cf r2 buckets domains custom get updates.sigo.sh --bucket-name sigo-desktop-updates
```

### Minimum-privilege R2 credentials (`desktop-release` environment)

Create an R2 API token scoped strictly to **Object Read & Write** on the single bucket **`sigo-desktop-updates`** (never grant account-wide or bucket-admin permissions) and store these secrets in the GitHub `desktop-release` environment:

- `CLOUDFLARE_ACCOUNT_ID`: Cloudflare account ID owning `sigo-desktop-updates`.
- `R2_UPDATES_ACCESS_KEY_ID`: Bucket-scoped R2 S3 access key ID.
- `R2_UPDATES_SECRET_ACCESS_KEY`: Bucket-scoped R2 S3 secret access key.

Optional overrides:

- `R2_UPDATES_BUCKET`: Override bucket name (defaults to `sigo-desktop-updates`).
- `R2_UPDATES_SESSION_TOKEN`: Optional session token when maintainers run local commands with short-lived credentials minted via `cf r2 temporary-credentials create`.

### Two-phase publication and verification

`apps/desktop/scripts/r2-updates.ts` publishes a release in two strict phases:

1. **Phase 1 (immutable objects)**: Uploads every required artifact under `releases/v<version>/` (`latest-mac.yml`, `latest-linux.yml`, `latest-linux-arm64.yml`, macOS `.zip` + `.zip.blockmap` for `arm64` and `x64`, Linux `.AppImage` for `x64` and `arm64`, and the versioned `manifest.json` copy) with `Cache-Control: public, max-age=31536000, immutable`, and verifies each object via `HEAD` (existence and exact byte length). Any failure aborts before touching `stable/manifest.json`.
2. **Phase 2 (atomic channel flip)**: Only after all Phase 1 objects are verified, overwrites `stable/manifest.json` with `Cache-Control: public, max-age=60, must-revalidate` and verifies it via `HEAD`. Re-running for the same version is idempotent.

```sh
# Validate locally without R2 credentials:
node apps/desktop/scripts/r2-updates.ts publish --dir <staging-dir> --dry-run

# Live two-phase publication (requires R2 environment variables):
node apps/desktop/scripts/r2-updates.ts publish --dir <staging-dir>

# Verify public anonymous HTTPS delivery and headers:
curl -fsSi https://updates.sigo.sh/stable/manifest.json
```

Confirm HTTP `200`, `cache-control: public, max-age=60, must-revalidate`, `content-type: application/json; charset=utf-8`, expected `version`, `paused: false`, and `feedPath: "releases/v<version>/"`.

### Emergency stop (`pause`) and rollback (`rollback`)

Because GitHub Releases are immutable, never delete or rewrite a published GitHub Release during an incident. Control Desktop update rollout through `stable/manifest.json` instead:

- **Pause updates within 60 seconds** (keeps all other manifest metadata intact and flips `paused: true` with 60s revalidation cache):

  ```sh
  node apps/desktop/scripts/r2-updates.ts pause --dry-run
  node apps/desktop/scripts/r2-updates.ts pause
  curl -fsSi https://updates.sigo.sh/stable/manifest.json
  ```

- **Roll back to a prior stable version** (fails closed unless all 10 required immutable objects under `releases/v<version>/` exist, are non-empty, and `releases/v<version>/manifest.json` passes schema validation; writes `stable/manifest.json` with `paused: false` and 60s cache):

  ```sh
  node apps/desktop/scripts/r2-updates.ts rollback <version> --dry-run
  node apps/desktop/scripts/r2-updates.ts rollback <version>
  curl -fsSi https://updates.sigo.sh/stable/manifest.json
  ```

### Post-release real-device cross-version acceptance checklist

After shipping the first stable Desktop release carrying in-app auto-update (`vN`) and a subsequent patch release (`vN+1`), execute this real-device cross-version upgrade verification before declaring the auto-update rollout complete:

1. **Feed and release parity**:
   - Confirm the GitHub Release for `desktop-v<N+1>` is published and immutable, contains only manual installers plus `SHA256SUMS` (no `.zip`, `.blockmap`, `latest-*.yml`, or `manifest.json`), and matches `SHA256SUMS`.
   - Confirm `curl -fsSi https://updates.sigo.sh/stable/manifest.json` returns HTTP `200`, `cache-control: public, max-age=60, must-revalidate`, `version: "<N+1>"`, `paused: false`, and `feedPath: "releases/v<N+1>/"`.
   - Confirm `curl -fsSI https://updates.sigo.sh/releases/v<N+1>/latest-mac.yml` returns HTTP `200` with `cache-control: public, max-age=31536000, immutable`.
2. **macOS Apple Silicon (`darwin-arm64`)**:
   - Install signed and notarized `Sigo-<N>-mac-arm64.dmg`, launch Sigo, sign in (Host daemon online, mobile phone connected), and start an active shell/agent terminal in `herdr-core`.
   - Trigger `Sigo -> Check for Updates...` (or wait for the background check), observe differential download progress in Settings -> General and the `Sigo` menu, and wait for the `Sigo v<N+1> is ready` toast and tray `Restart to Update (v<N+1>)` entry.
   - Click `Restart to update` (no online quit confirmation dialog should appear). Confirm Sigo relaunches at `v<N+1>` (`arm64`), the existing `herdr-core` terminal stayed alive with uninterrupted output, and the mobile client automatically reconnects through Host daemon/Relay.
3. **macOS Intel (`darwin-x64`)**:
   - Repeat the `vN -> vN+1` hot-update flow on an Intel Mac starting from signed and notarized `Sigo-<N>-mac-x64.dmg`.
   - Confirm `lipo -info` / Activity Monitor reports native `x86_64` after relaunch, `v<N+1>` is active, the `herdr-core` terminal survived, and mobile reconnect succeeded.
4. **Linux AppImage (`linux-x64` and `linux-arm64`)**:
   - Launch `Sigo-<N>-linux-<arch>.AppImage` directly (ensuring `APPIMAGE` is set in the environment), link Host daemon with an active terminal and mobile session, and verify differential in-place download (`latest-linux.yml` / `latest-linux-arm64.yml`) followed by `Restart to update`.
   - Confirm the AppImage binary updates in place to `v<N+1>`, the running `herdr-core` terminal stays alive, and mobile reconnects automatically.
   - Verify that launching an extracted/non-AppImage build (`APPIMAGE` unset) gracefully degrades to manual download (`Download update` opens the GitHub Release URL).
5. **Windows (`win32-x64`, unsigned manual fallback)**:
   - Launch `Sigo-<N>-win-x64.unsigned.exe`, trigger update check against `v<N+1>`, and confirm Sigo reports `v<N+1>` available across Settings -> General, the one-time toast, the `Sigo` menu, and the system tray without attempting an in-app download or silent install.
   - Click `Download update` and confirm it opens `https://github.com/sigoai/sigo/releases/tag/desktop-v<N+1>` in the default browser.
