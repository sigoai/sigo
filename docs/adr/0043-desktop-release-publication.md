---
status: accepted (Electron packaging and Intel/Windows/Linux targets superseded by ADR-0087)
---

# Desktop Release Publication

> Electron packaging and the macOS Intel (x64), Windows (x64), and Linux (x64/arm64) Desktop targets below are superseded by [ADR-0087](./0087-native-desktop-workbench-on-nsh.md): Sigo Desktop ships exclusively for macOS on Apple Silicon (arm64, macOS 14+) via `nsh package --arch arm64`, with Sigo's release pipeline bundling and inside-out signing the Host daemon. Protected-tag governance and signing/notarization/Gatekeeper verification remain in force.
>
> Status 2026-12-20: the NSH workflow ([desktop-nsh-package.yml](../../.github/workflows/desktop-nsh-package.yml)) reads no target list (`.github/desktop-targets.json` is unused) and creates no GitHub Release or `SHA256SUMS`. It uploads the verified DMG and update archive (with its `.sha256`) as a workflow artifact and publishes the signed `https://updates.sigo.sh/nsh/` feed.

Date: 2026-12-09. This extends the Desktop release gate in [ADR-0041](./0041-ci-tiers-and-trunk-promotion.md). A maintainer starts a release by pushing a protected `desktop-vX.Y.Z` tag for a commit on `main` with a successful `ci-ok` check. The tag sets the version and fixes the source commit for every build. That commit declares its release targets in [the Desktop target list](../../.github/desktop-targets.json). GitHub Actions publishes the release automatically after Desktop E2E and verification of the complete installer set.

## Supported build targets

| Target              | Installer          | Distribution checks                                                                                                   |
| ------------------- | ------------------ | --------------------------------------------------------------------------------------------------------------------- |
| macOS arm64 and x64 | Separate DMGs      | Verify Developer ID Application signatures, Apple notarization tickets on the app and DMG, and Gatekeeper assessment. |
| Windows x64         | NSIS installer     | Verify installation and label the installer as unsigned in the filename and release notes.                            |
| Linux x64 and arm64 | Separate AppImages | Publish SHA-256 checksums and signed build provenance for the AppImages.                                              |

Each installer is built and launched on the matching OS and architecture. The GitHub-hosted Intel VM cannot initialize Electron's graphics backends. The unchanged Intel DMG runs under Rosetta on a GitHub-hosted Apple Silicon runner, with a virtual Metal GPU, in a nightly unsigned preview of `main` rather than as a release gate: the translated run proved too slow and flaky to block publication, and Intel Macs are a small share of users. Test the actual packaged application with an isolated `herdr-core`: launch the app, discover the Core, open a terminal, take control, and confirm input arrives. Windows requires native named pipe discovery and connection. `herdr-core` is installed separately for the release tests and remains a user prerequisite.

## Publication

Keep macOS signing credentials in a protected GitHub environment and limit release write access to the publication job. Missing macOS credentials, a failed macOS signature or notarization check, or a failed package test blocks publication. A maintainer can dispatch a single-target preview from a branch to verify the installer independently. A preview has read-only repository access, uses ad-hoc signing on macOS, and uploads a workflow artifact.

Collect the verified installers, `SHA256SUMS`, and release notes in a GitHub Release draft. Before publishing, confirm that the tag still resolves to the build commit and that the draft contains every expected installer with the verified digest. Publish the complete draft as an immutable release. A failed attempt can be retried against the same tag before publication. Once published, fixes ship under a new version.

Publishing every declared target together gives each version a predictable set of downloads. Choose the target list before tagging. The initial 0.1.0 publication recovers the four installers that passed the tagged run and provides Linux checksums. Subsequent releases verify signing, notarization, and Gatekeeper for both macOS architectures. Since 0.1.4 the Rosetta terminal check for the x64 executable runs nightly and no longer blocks publication; a regression it finds is handled by pausing or rolling back the update feed and shipping a fix. Future automated publications also attest Linux build provenance. The first release requires Windows Core support and a macOS signing identity. Authenticode signing can be added once a Windows signing identity is available. GitHub Releases is the first distribution channel. In-app updates are a separate decision.
