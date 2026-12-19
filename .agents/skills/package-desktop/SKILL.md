---
name: package-desktop
description: Use when building or verifying macOS DMG packages for Sigo, checking Developer ID code signing and Apple notarization, or troubleshooting dual-architecture packaging triggered by `desktop-vX.Y.Z` tags.
---

# Sigo Desktop Packaging (macOS DMG)

| Request                | Entrypoint                                                               |
| ---------------------- | ------------------------------------------------------------------------ |
| Local preview DMG      | Build current Mac architecture preview DMG (`SIGO_DESKTOP_SIGNED=false`) |
| Local signed DMG       | Sign & notarize with local credentials (`SIGO_DESKTOP_SIGNED=true`)      |
| Verify existing DMG    | `bash apps/desktop/scripts/verify-dmg.sh <dmg-path>`                     |
| Inspect CI release run | Locate workflow runs and dual-arch artifacts for `desktop-vX.Y.Z`        |

## Local Build

Run on macOS from the repository root with a 3-part semver greater than `0.0.0`. Match the Node major version in `.nvmrc` and current Mac architecture, with Rust and the `wasm32-unknown-unknown` target installed (if Zig is not installed, `SIGO_TERMINAL_VT_PREBUILT=1` uses prebuilt terminal-vt Wasm from `wasm.json`):

```bash
(
  set -e
  export SIGO_DESKTOP_SIGNED=false
  version=0.1.0
  arch=$(node -p 'process.arch')
  output=.scratch/desktop-package
  artifact="Sigo-$version-mac-$arch.dmg"
  zip_artifact="Sigo-$version-mac-$arch.zip"
  blockmap_artifact="$zip_artifact.blockmap"

  pnpm install --frozen-lockfile
  pnpm exec turbo run build --filter=@sigo/desktop...
  pnpm --filter @sigo/desktop package:mac "$version"
  bash apps/desktop/scripts/verify-dmg.sh "$output/$artifact"
  cd "$output"
  shasum -a 256 "$artifact" "$zip_artifact" "$blockmap_artifact"
)
```

Base results strictly on the current build and verification run. `package:mac` produces the `.dmg` installer together with the auto-update `.zip` archive and `.zip.blockmap` differential index. `verify-dmg.sh` validates the `.zip.blockmap` structure and size match, extracts `Sigo.app` from both the `.dmg` and the `.zip` (via `ditto -x -k`), verifies binary architecture, signature, stapled notarization ticket and Gatekeeper status (when signed), `app.asar.unpacked` whitelist, and launches the workbench to check `sigo-local://` protocol hosting and cross-origin isolation headers. Report version, arch, signed/preview mode, DMG/ZIP/blockmap paths, SHA-256, and checks passed. If no GUI session is available, explicitly mark launch and protocol-hosting checks unverified. For real-core terminal checks, use the isolated setup in [verify-desktop](../verify-desktop/SKILL.md).

## Verifying an Existing DMG

Check out the matching source commit and architecture, build prerequisites if missing, and run `bash apps/desktop/scripts/verify-dmg.sh <dmg-path>` with `SIGO_DESKTOP_SIGNED=false` (preview) or `true` (signed & notarized).

## Local Signing & Notarization

When explicitly asked for a signed and notarized build, set `SIGO_DESKTOP_SIGNED=true` and confirm the environment provides `CSC_LINK`, `CSC_KEY_PASSWORD`, `APPLE_API_KEY` (path to `.p8` outside the repo), `APPLE_API_KEY_ID`, and `APPLE_API_ISSUER` (report only missing variable names, never values). Run `verify-dmg.sh` with `SIGO_DESKTOP_SIGNED=true` and report stapled notarization ticket and Gatekeeper status. See [README.md](../../../README.md) for CI secret names.

## Inspecting CI Packaging

Defined in [desktop-nsh-package.yml](../../../.github/workflows/desktop-nsh-package.yml). Pushing a new `desktop-vX.Y.Z` (or `desktop-nsh-vX.Y.Z`) tag whose commit is on the default branch triggers macOS Apple Silicon NSH packaging and publication.

Find the run by commit SHA:

```sh
gh run list --workflow desktop-nsh-package.yml --event push --commit <commit-sha>
gh run view <run-id> --log-failed
```

When green, verify both Apple Silicon and Intel DMGs along with their `SHA256SUMS`, and report the run URL, architectures, and signing mode.

## Troubleshooting

| Symptom                                    | Check First                                                                                     |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------- |
| Missing Web or Wasm artifacts              | Verify Rust + `wasm32-unknown-unknown`; set `SIGO_TERMINAL_VT_PREBUILT=1` if Zig is unavailable |
| App fails to launch or host check fails    | Inspect `verify-dmg.sh` output; check ASAR production dependencies and Web `dist/` assets       |
| Missing signing credentials / notarization | Check missing env names or inspect Apple notarization log via `xcrun notarytool log`            |
| Pushed tag produced no artifacts           | Confirm tag matches `desktop-vX.Y.Z`, points to a commit on the default branch, and check jobs  |
