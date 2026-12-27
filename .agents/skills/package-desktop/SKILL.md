---
name: package-desktop
description: Use when building or verifying the macOS Apple Silicon NSH Desktop package for Sigo (`Sigo.app`, DMG, complete-app update archive), checking Developer ID code signing and Apple notarization, or troubleshooting the `desktop-vX.Y.Z` tag packaging workflow.
---

# Sigo Desktop Packaging (macOS Apple Silicon, NSH)

Sigo Desktop is a native NSH app ([ADR-0087](../../../docs/adr/0087-native-desktop-workbench-on-nsh.md)). It ships for Apple Silicon macOS (`arm64`) only: no Intel, Linux, or Windows builds, and no `.nshpkg` OTA updates.

| Request                | Entrypoint                                                                      |
| ---------------------- | ------------------------------------------------------------------------------- |
| Local preview package  | `bash apps/desktop/scripts/package-nsh-mac.sh --signed false` (see below)       |
| Local signed package   | Same script with `--signed true` and signing credentials                        |
| Verify an existing app | `bash apps/desktop/scripts/verify-nsh-bundle.sh --app <Sigo.app> --archive ...` |
| Automation app for E2E | `pnpm --filter @sigo/desktop package:automation`                                |
| Inspect CI release run | `.github/workflows/desktop-nsh-package.yml` runs for the `desktop-vX.Y.Z` tag   |

## Local Build

Run on an Apple Silicon Mac from the repository root, with the Node major version from `.nvmrc`, a Rust toolchain, and the `nsh` CLI (>= 0.10.1) on `PATH`, in `NSH_BIN`, or in the per-user cache that `apps/desktop/scripts/nsh-cli.mjs` resolves. The version must be a three-part semver greater than `0.0.0`.

```bash
(
  set -e
  version=0.1.0
  target=aarch64-apple-darwin
  output=.scratch/desktop-nsh-package/release

  pnpm install --frozen-lockfile
  cargo build --release --locked --target "$target" -p sigo
  node tooling/check/rust-binary-guard.mjs --target "$target"
  bash apps/desktop/scripts/package-nsh-mac.sh \
    --version "$version" \
    --daemon "target/$target/release/sigo" \
    --out "$output" \
    --mode release \
    --signed false \
    --dmg
  bash apps/desktop/scripts/verify-nsh-bundle.sh \
    --app "$output/Sigo.app" \
    --archive "$output/Sigo-$version-macos-aarch64.tar.gz" \
    --mode release \
    --expected-version "$version"
  cd "$output" && shasum -a 256 Sigo-"$version"-macos-aarch64.*
)
```

`package-nsh-mac.sh` calls `build-nsh-mac.sh` and then `sign-nsh-mac.sh`; the build never sees the signing credentials ([ADR-0106](../../../docs/adr/0106-desktop-release-candidates-before-the-tag.md)). Together they run `nsh package`, inject the arm64 Host daemon (`sigo`), build `apps/web` without the Web workbench (`build:desktop`) and bundle it into `Contents/Resources/web-dist` (or use `--web-dist`), sign inside-out with Hardened Runtime, and, when signed, notarize and staple. They then write the complete-app update archive `Sigo-<version>-macos-aarch64.tar.gz` with its `.sha256`, and with `--dmg` a `Sigo-<version>-macos-aarch64.dmg`.

`verify-nsh-bundle.sh` checks the main binary and Host daemon are arm64 only, the Host daemon does not link forbidden frameworks, the bundled Web entrypoint and assets exist, no `.nshpkg` files are present, `CFBundleShortVersionString` matches, both signatures verify with Hardened Runtime, release binaries contain no dev or test markers, and the archive is a complete-app `.tar.gz`. When signed, it also checks the Developer ID requirement, the stapled ticket (`xcrun stapler validate`), Gatekeeper (`spctl`), and that the app was compiled to verify its bundled Host daemon before running it.

Base results strictly on the current run. Report version, signed or preview mode, artifact paths, SHA-256, and the verification output. Launch and real-core terminal checks are not part of packaging: use [verify-desktop](../verify-desktop/SKILL.md), and mark them unverified when no GUI session is available.

## Local Signing & Notarization

Only when explicitly asked for a signed build, pass `--signed true` (or `SIGO_DESKTOP_SIGNED=true`) and confirm the environment provides `CSC_LINK` (base64 Developer ID Application certificate), `CSC_KEY_PASSWORD`, `APPLE_API_KEY_ID`, `APPLE_API_ISSUER`, and either `APPLE_API_KEY` (path to a `.p8` outside the repo) or `APPLE_API_KEY_BASE64`. `--sign-identity` or `SIGO_MAC_SIGN_IDENTITY` selects an identity already in your keychain. Report only missing variable names, never values.

## Inspecting CI Packaging

[desktop-nsh-package.yml](../../../.github/workflows/desktop-nsh-package.yml) runs when a `desktop-vX.Y.Z` tag covered by the tag ruleset is pushed on a commit reachable from `main`; `workflow_dispatch` builds an unsigned preview, or with `signed-rehearsal` a signed candidate that is not published. Jobs:

1. `release-tag` validates the tag, source commit, CI gate, and packaging preview.
2. `package-macos-arm64` (`macos-15`, environment `desktop-signing`) builds `sigo`, runs `package-nsh-mac.sh --mode release --dmg`, runs `verify-nsh-bundle.sh`, and uploads the `.tar.gz`, `.sha256`, `.dmg`, and `release-manifest.json` as `desktop-nsh-release-macos-aarch64`. Its job outputs carry the artifact id and the SHA-256 of the archive and manifest.
3. `upgrade-gate` (`macos-15`) lets the signed app take over computers that run the published 0.1.25 and 0.1.30 ([ADR-0101](../../../docs/adr/0101-one-os-managed-daemon-that-follows-desktop.md)). A signed rehearsal ends here.
4. `publish-nsh` (environment `desktop-release`) downloads that artifact by id, checks it against the package job digests, prepares the versioned R2 archive, publishes the verified DMG through GitHub Releases, and verifies the updated stable feed. See [release-desktop](../release-desktop/SKILL.md).

```sh
gh run list --workflow desktop-nsh-package.yml --event push --commit <commit-sha>
gh run view <run-id> --log-failed
```

When green, report the run URL, signing mode, artifact names, and the verified live feed version.

## Troubleshooting

| Symptom                                    | Check First                                                                                                                                                             |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Unable to locate the nsh ... CLI`         | Install `nsh` >= 0.10.1 on `PATH` or set `NSH_BIN`                                                                                                                      |
| Refuses to run on this machine             | Packaging needs Darwin `arm64`; Intel Macs and other OSes are unsupported                                                                                               |
| Host daemon arch or framework error        | Rebuild `sigo` for `aarch64-apple-darwin`; run `node tooling/check/rust-binary-guard.mjs`                                                                               |
| Missing bundled Web entrypoint             | Run `pnpm exec turbo run build:desktop --filter=@sigo/web`, or pass that `apps/web/dist-desktop` as `--web-dist`; `apps/web/dist` has the Web workbench and is rejected |
| Missing signing credentials / notarization | Check missing env names; inspect `xcrun notarytool log` for the rejected submission                                                                                     |
| Pushed tag produced no artifacts           | Confirm tag format, ruleset coverage, and that the commit is reachable from `main`                                                                                      |
