---
name: release-desktop
description: Publish, preview, or resume a stable Sigo Desktop release through GitHub Actions.
---

# Release Sigo Desktop

Use the repository Node version and authenticated GitHub CLI. An explicit release request authorizes the normal tag push. Preview, plan, and status requests leave tags and public releases alone.

## Select the candidate

Run the matching invocation:

```sh
node .agents/skills/release-desktop/scripts/preflight.mjs
node .agents/skills/release-desktop/scripts/preflight.mjs 0.1.28
```

Without a version, inspect the highest reserved tag first. Advance its patch after publication. Explicitly select a greater version after abandoning a failed release. Keep the selected commit and version while monitoring.

- `waiting-for-ci`: wait for the exact main push's `ci-ok`. Cloudflare promotion is separate.
- `waiting-for-macos`: the required tier has no macOS checks. Wait for a running `macos.yml` run of the candidate, or dispatch `macos.yml` on `main` and confirm the run SHA matches the candidate. It can run beside the preview. Diagnose a failed run before retrying.
- `waiting-for-preview`: wait for a running preview or dispatch `desktop-nsh-package.yml` on `main` with the selected version. Confirm the run SHA matches the candidate. Require a successful run with the verified preview artifact. Diagnose a failed preview before retrying.
- `signing-blocked`: report missing configuration names or the pin mismatch. Use [Desktop release operations](../../../docs/agents/desktop-release-operations.md) for credential setup or recovery.
- `ready`: collect the [terminal control evidence](../../../docs/agents/desktop-release-operations.md#terminal-control-evidence-adr-0095) on the candidate commit, then proceed to the protected tag.
- `waiting-for-release`: locate and monitor the exact tagged workflow. The tagged run includes `upgrade-gate` and `idle-recovery-gate` before `publish-nsh`; do not report a release as complete until all pass. Before the first ADR-0093 release, confirm `tooling/bench/desktop-nsh/release-limits.json` is signed off from repeated controlled reference runs ([Desktop release operations](../../../docs/agents/desktop-release-operations.md#signed-candidate-idlerecovery-gate-adr-0093)).
- `resume-publication`: inspect the failure and rerun the publication job after resolving it. Rerun failed jobs only (`gh run rerun <run-id> --failed`), which keeps the package job outputs that bind the artifact. Reuse the original verified artifact and its bound signed-candidate evidence; if `Verify the package set against its build job` or the download by id fails, stop and follow [Archive binding](../../../docs/agents/desktop-release-operations.md#archive-binding); never rewrite evidence or limits to accept a noisy or regressing candidate. A noisy Gate 10 run must be rerun on the fixed quiet runner.
- `release-failed`: inspect the failed job. A failed `upgrade-gate` means the signed app does not take over a published version ([signed rehearsal](../../../docs/agents/desktop-release-operations.md#upgrade-gate-and-signed-rehearsal-adr-0101)). A failed `idle-recovery-gate` means missing, mismatched-commit/version/package-digest, or incomplete evidence; noisy conditions that must be remeasured; or a candidate regression. Fix the regression in a new verified commit and version, or rerun a noisy/transient run. Code fixes require a new verified commit and a new version. Get approval before changing the requested version.
- `missing-public-release`: inspect the verified original run and publication state. Restoring an installer from an existing workflow artifact requires approval if the workflow did not provide that public publication route.
- `published`: verify the existing release and return its links. A historical release may be older than the stable feed.

When the candidate raises the Workspace sync contract, the Service, Web, Desktop and CLI go out together. Follow [the joint release](../../../docs/agents/desktop-release-operations.md#releases-that-raise-the-workspace-sync-contract).

## Push and monitor

Verify both fetch and push URLs for `origin` point to `sigoai/sigo`. Fetch main and rerun preflight immediately before pushing. If the remote tag appeared, resume only when it resolves to the selected commit. If the candidate changed, verify the new candidate before proceeding.

```sh
(
  set -eu
  git fetch origin main
  git merge-base --is-ancestor "$commit" FETCH_HEAD
  ref="refs/tags/$tag"
  if git show-ref --verify --quiet "$ref"; then
    test "$(git cat-file -t "$ref")" = tag
    test "$(git rev-parse "$ref^{commit}")" = "$commit"
  else
    git tag -a "$tag" "$commit" -m "Sigo Desktop $version"
  fi
  git push --no-follow-tags origin "$ref:$ref"
)
```

Find the [tagged workflow](../../../.github/workflows/desktop-nsh-package.yml) by tag and SHA:

```sh
gh run list --repo sigoai/sigo --workflow desktop-nsh-package.yml --event push --branch "$tag" --commit "$commit"
```

Report stage changes. Use [package-desktop](../package-desktop/SKILL.md) for installer failures. Keep the tag, checks, and publication path intact.

## Verify completion

Require a successful `upgrade-gate`, `idle-recovery-gate` and `publish-nsh` job (or the matching versioned publication receipt for a historical release). Evidence must be a quiet, complete, candidate-bound Gate 10 run; noisy evidence requires a rerun on the fixed reference runner. Confirm the GitHub Release contains the Apple Silicon DMG and checksums. For the new stable release, check the public Latest page, anonymous DMG download, and that the verified live feed advertises the selected version and archive. Return the public Release, DMG, update feed, workflow, and any unverified device acceptance.

Use [Desktop release operations](../../../docs/agents/desktop-release-operations.md) when provisioning or rotating credentials, holding or rolling back updates, or running cross-version device acceptance.
