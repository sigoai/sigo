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
- `ready` means announce the selected version and commit, then fetch and tag the verified commit. The tag supplies the packaged version. Leave manifest versions out of the release procedure.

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

## Verify the release

The NSH workflow does not create a GitHub Release. A release is complete when the tagged `desktop-nsh-package.yml` run is green: `package-macos-arm64` uploaded the verified `desktop-nsh-release-macos-aarch64` artifact (`Sigo-<version>-macos-aarch64.dmg`, `.tar.gz`, and `.tar.gz.sha256`), and `publish-nsh` published the signed feed and verified it live.

```sh
gh api "repos/sigoai/sigo/commits/refs/tags/$tag" --jq .sha
gh run view <run-id> --repo sigoai/sigo --json conclusion,jobs,url
curl -fsS https://updates.sigo.sh/nsh/stable/latest.json
```

Apple Silicon macOS (`aarch64`) is the only target ([ADR-0087](../../../docs/adr/0087-native-desktop-workbench-on-nsh.md)); `.github/desktop-targets.json` is not read by the workflow. Confirm the live `latest.json` reports the selected `version` and that its `platforms` entry points at `nsh/releases/v<version>/Sigo-<version>-macos-aarch64.tar.gz`. The preflight `published` state only detects GitHub Releases from the retired Electron pipeline; an NSH release resolves as `existing-tag`.

Return the version, workflow link, artifact name, live feed version, and any verification limitations. A queued run or a run that skipped `publish-nsh` is still in progress.

## Auto-update feed (`updates.sigo.sh`)

Desktop in-app updates are served anonymously over HTTPS from Cloudflare R2 bucket `sigo-desktop-updates` bound to custom domain `https://updates.sigo.sh` (`minTLS: 1.2`). This feed is isolated from `sigo.sh`, `api.sigo.sh`, and `relay.sigo.sh` and requires no Account Service or Worker runtime. The NSH feed lives under the `nsh/` prefix.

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

### Credentials

Create an R2 API token scoped strictly to **Object Read & Write** on the single bucket **`sigo-desktop-updates`** (never grant account-wide or bucket-admin permissions) and store these in the GitHub `desktop-release` environment:

- `CLOUDFLARE_ACCOUNT_ID`: Cloudflare account ID owning `sigo-desktop-updates`.
- `R2_UPDATES_ACCESS_KEY_ID` and `R2_UPDATES_SECRET_ACCESS_KEY`: bucket-scoped R2 S3 credentials.
- `SIGO_DESKTOP_UPDATE_SIGNING_KEY` (secret): Ed25519 PKCS#8 key that signs `latest.json`.
- `SIGO_DESKTOP_UPDATE_PUBLIC_KEY` (variable): public key pin, also embedded in the app at package time.

Optional: `R2_UPDATES_BUCKET` (defaults to `sigo-desktop-updates`) and `R2_UPDATES_ENDPOINT` (`apps/desktop/scripts/r2-nsh-transport.ts`).

### Signed two-phase publication

`apps/desktop/scripts/publish-nsh-update.ts` has three commands:

- `stage` signs `latest.json` and writes `latest.json.sig` for a packaged archive (needs `SIGO_DESKTOP_UPDATE_SIGNING_KEY`).
- `publish` verifies the signature, schema, archive SHA-256, and size before any upload. Phase 1 uploads immutable `nsh/releases/v<version>/{Sigo-<version>-macos-aarch64.tar.gz,latest.json,latest.json.sig}` (`Cache-Control: public, max-age=31536000, immutable`) and checks each with `HEAD`. Phase 2 then overwrites `nsh/stable/latest.json` and `.sig` (`public, max-age=60, must-revalidate`). `--pause` performs Phase 1 only, and `--dry-run` uploads nothing.
- `set-minimum-version` signs and publishes `nsh/stable/minimum-version.json` (`--minimum-version`, `--download-url`, `--ttl-days`, default 90), which makes older clients require an update.

```sh
SIGO_DESKTOP_UPDATE_SIGNING_KEY=... node apps/desktop/scripts/publish-nsh-update.ts stage \
  --version <X.Y.Z> --archive <Sigo-X.Y.Z-macos-aarch64.tar.gz> --out <stage-dir> --base-url https://updates.sigo.sh
node apps/desktop/scripts/publish-nsh-update.ts publish --version <X.Y.Z> --archive <archive> \
  --manifest <stage-dir>/latest.json --signature <stage-dir>/latest.json.sig --public-key <pin> --dry-run
curl -fsSi https://updates.sigo.sh/nsh/stable/latest.json
```

Confirm HTTP `200`, `cache-control: public, max-age=60, must-revalidate`, and the expected `version`.

### Holding or rolling back a release

Never rewrite objects under `nsh/releases/v<version>/`; they are immutable. There is no dedicated pause or rollback command. To hold a release, publish it with `--pause` so the stable feed does not advance. To point the stable feed back at an earlier version, rerun `publish` with that version's archive, `latest.json`, and `latest.json.sig` (downloadable from `https://updates.sigo.sh/nsh/releases/v<version>/`). Record which command ran and the live feed afterwards.

### Post-release cross-version acceptance

After shipping a release `vN+1` while `vN` is installed on a real Apple Silicon Mac:

1. Confirm `https://updates.sigo.sh/nsh/stable/latest.json` reports `v<N+1>` and its signature verifies (the `publish-nsh` job does this with `verifyNshManifestBytes`).
2. Install `Sigo-<N>-macos-aarch64.dmg`, launch Sigo, sign in (Host daemon online, mobile phone connected), and start an active terminal in `herdr-core`.
3. Trigger `Sigo -> Check for Updates...` (or wait for the background check), wait until the update is staged, and restart to update.
4. Confirm Sigo relaunches at `v<N+1>`, the window route and tab are restored from the update handoff, the `herdr-core` terminal stayed alive with uninterrupted output, and the mobile client reconnects through Host daemon or Relay.
