---
status: superseded by ADR-0087
---

# Desktop In-App Auto-Update

> Superseded by [ADR-0087](./0087-native-desktop-workbench-on-nsh.md): `nsh/updater` with a signed `latest.json` on R2 and a Sigo-owned signed minimum-version file replace `electron-updater` and the Electron manifest plane described below.

Date: 2026-12-09. This extends [ADR-0043](./0043-desktop-release-publication.md), which established GitHub Releases as the first Desktop distribution channel and left in-app updates as a separate decision. It also builds on [ADR-0006](./0006-desktop-hosted-companion.md), [ADR-0014](./0014-one-environment-service-per-computer.md), and [ADR-0040](./0040-separate-api-and-relay-origins.md).

## Context

Sigo Desktop runs as a long-lived tray application that hosts Companion in the background after windows close so phones stay connected. Developers frequently leave Desktop running for weeks without restarting or visiting GitHub Releases. Without in-app updates, Desktop installations drift behind protocol, security, and terminal renderer improvements. In addition, GitHub Immutable Releases prevent mutating a published release tag, so maintainers need an independent mechanism to pause rollout or roll clients back to a previously verified version if a regression is discovered after publication.

## Ownership and Origin Isolation

- **Desktop host owns updates**: Update checks, manifest validation, package downloads, user preferences, and restart coordination belong exclusively to the Electron main process alongside windows, native menus, the tray, and launch-at-login. Companion neither manages nor reads Desktop update state. Local `herdr-core` keeps its independent installation and upgrade lifecycle.
- **Dedicated update origin**: Desktop fetches updates from a dedicated public Cloudflare R2 bucket (`sigo-desktop-updates`) served at `https://updates.sigo.sh`. This origin is completely independent of the Account Service (`api.sigo.sh`) and Relay (`relay.sigo.sh`). Official-account users, self-hosted Service users, and signed-out local users all check the same official update origin without sharing credentials.
- **Zero-telemetry anonymous requests**: All update requests are plain anonymous GET requests with no authorization headers, cookies, account identifiers, or device fingerprints.
- **Strict renderer isolation**: The workbench renderer keeps its strict CSP and never makes external update network requests. The main process exposes only validated state snapshots and explicit commands over workbench-verified IPC (`window.desktopWorkbench.updates`), validating all IPC arguments with Zod and returning stable generic errors without leaking internal validation details.

## Storage Layout and Two-Phase Distribution

GitHub Releases continues to host only human-facing installers (macOS `.dmg`, Windows `.unsigned.exe`, Linux `.AppImage`) and `SHA256SUMS`, keeping the existing immutable release verification unpolluted by updater metadata.

Cloudflare R2 hosts machine-consumed update artifacts in two cache tiers:

1. **Immutable release directories** (`releases/v<X.Y.Z>/`, `Cache-Control: public, max-age=31536000, immutable`):
   - macOS `arm64` and `x64` signed and notarized `.zip` archives, `.zip.blockmap` differential maps, and a merged dual-architecture `latest-mac.yml`.
   - Linux `x64` and `arm64` `.AppImage` binaries with `latest-linux.yml` and `latest-linux-arm64.yml`.
   - A versioned copy of `manifest.json` so rollback can recover exact release metadata.
   - Reserved space for signed Windows `.exe`, `.blockmap`, and `latest.yml` once Authenticode signing is available.
2. **Mutable channel pointer** (`stable/manifest.json`, `Cache-Control: public, max-age=60, must-revalidate`):
   - Points to the active stable version, allowing normal releases, emergency pauses (`paused: true`), and rollbacks to take effect globally within one minute.

Release publication is two-phase and idempotent: CI first completes the immutable GitHub Release, then uploads and verifies every file under `releases/v<X.Y.Z>/` before atomically updating `stable/manifest.json`. Clients never observe a newer manifest pointing to missing artifacts.

## Two-Layer Update Protocol

- **Control plane (`stable/manifest.json`)**: The main process fetches and validates `stable/manifest.json` with a strict Zod schema (`schemaVersion`, `channel`, strict three-part `version`, `publishedAt`, boolean `paused`, optional `minimumVersion`, allowlisted HTTPS `releaseNotesUrl`, relative `feedPath` matching `releases/v<version>/`, and per-platform `platforms` policies with `mode: "auto" | "manual"` and HTTPS `downloadUrl`).
- **Execution plane (`electron-updater` Generic Provider)**: When `paused` is false, `manifest.version` is strictly greater than the running version (monotonic semver check rejecting downgrades), the platform supports auto-update, and download is permitted, the main process resolves the same-origin immutable feed URL (`resolveFeedUrl`) and delegates differential `.blockmap` download, SHA-512/signature verification, and native installation to `electron-updater`.
- **Transport and path safety**: Production accepts only `https://` update origins, rejects redirects on manifest fetches, and verifies that resolved `feedPath` URLs remain same-origin with no path traversal, query, or fragment smuggling. Loopback `http://127.0.0.1` and `http://[::1]` origins are accepted only when explicitly configured via `SIGO_UPDATES_URL` for local development or automated testing.

## Platform Degradation Baseline

| Platform           | Policy                                                                                                                                                   |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| macOS (arm64, x64) | Full in-app auto-update via signed, notarized `.zip` and `.zip.blockmap` verified with Developer ID, `stapler`, `spctl`, and `lipo`.                     |
| Linux (x64, arm64) | In-app auto-update when running as an AppImage (`APPIMAGE` set); automatically degrades to `manual` mode when not running as AppImage.                   |
| Windows (x64)      | Declared `mode: "manual"` until an Authenticode signing certificate is configured. Never disables signature verification or auto-runs unsigned binaries. |

## Non-Disruptive Lifecycle, QuitGuard, and Preferences

- **Background silence vs. manual clarity**: Startup checks (delayed to avoid cold-start contention), periodic 4-hour checks, and system wake catch-up checks (throttled to at least 1 hour since the last completed check) fail silently without interrupting terminal work. Manual checks triggered from Settings or the `Sigo` application menu surface concise, redacted error messages and allow retrying. Concurrent checks are deduplicated.
- **Desktop update timing**. Verified downloads install silently while the system has been idle for 15 minutes with only the Workbench open, or when all Desktop windows have closed. Closing all windows installs without relaunching. Desktop checks eligibility again after preparing the handoff. Optional ready updates appear once per release via a toast with persistent controls in Settings, the `Sigo` menu, and the tray menu. A required release keeps the existing banner across Workbench views.
- **QuitGuard and Host daemon coordination**. Controlled update installation skips confirmation, releases the single-instance lock, and hands off to the native installer. The OS-managed Host daemon and `herdr-core` terminals continue running. A normal quit may apply a downloaded update silently without relaunching. Desktop skips installation during OS shutdown or sign-out.
- **Update handoff**. Desktop restores the Workbench route, selected tab, and window geometry on relaunch. It displays the previous frame while the live panes reopen using the Core layout. A version-bound file within Electron `userData` is written with mode `0600`. Desktop removes the frame from disk on the new version's startup and limits use to 10 minutes after capture. The installed release shows one completion toast with its verified release-notes link.
- **Local preferences and overrides**: Desktop persists `{ autoDownload, dismissedVersion? }` in Electron `userData/update-preferences.json` with mode `0600`, falling back safely to defaults (`{ autoDownload: true }`) when missing or corrupt. Preferences never write to `$SIGO_STATE_DIR`. Unpackaged development builds default to `disabled` unless `SIGO_UPDATES_URL` is set, and `SIGO_DISABLE_AUTO_UPDATE=1` disables updates globally.
