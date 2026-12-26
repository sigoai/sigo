---
status: accepted
---

# Desktop Release Publication

Sigo Desktop ships for Apple Silicon Macs running macOS 14 or later through the native NSH pipeline ([ADR-0087](./0087-native-desktop-workbench-on-nsh.md)). GitHub Releases provides the signed and notarized DMG for installation. Cloudflare R2 provides the signed complete-app archive for in-app updates.

## Candidate and tag

> [ADR-0106](./0106-desktop-release-candidates-before-the-tag.md) replaces this section once its cutover is done: the candidate is built, signed and verified before the tag, and the tag only publishes it.

A maintainer selects a stable version and a commit on `main`. The commit must have a successful `ci-ok` job from a push to `main` ([ADR-0041](./0041-ci-tiers-and-trunk-promotion.md)) and a verified unsigned packaging preview from the [Desktop workflow](../../.github/workflows/desktop-nsh-package.yml). The preview builds the same package shape on the native target, with an ad-hoc signature and without access to production signing credentials.

The protected `desktop-vX.Y.Z` tag pins both source and release version. Its workflow checks the candidate evidence before building a signed package. Finish the pending release before bumping the patch, or explicitly select a higher version when a source fix must replace a failed release. Existing tags continue to identify their original commits.

## Publication and recovery

The signed build bundles the Host daemon and Web surfaces, signs inside out with Developer ID and Hardened Runtime, notarizes and staples the app and DMG, and verifies the complete-app update archive. It uploads the verified packages and a manifest that binds their digests and sizes to the commit and tag.

The signed release candidate also requires passing Desktop idle and recovery evidence bound to its package digest before publication. [ADR-0093](./0093-event-driven-desktop-and-idle-release-gate.md) specifies the scenarios and measurement rules.

The publication job serializes stable writes. It prepares immutable versioned R2 objects, publishes the checked DMG and checksums through a GitHub Release, and advances the stable feed. It rejects versioned content conflicts and refuses to move the stable feed backwards during a normal release. The public installer and signed update feed are verified before writing the versioned publication receipt.

Retry an interrupted build or publication against the same tag and reuse the verified artifact once uploaded. A resident GitHub draft or publicly visible installer can be resumed through the same publication job. An archive or release asset with different content needs a new version. A separate maintenance operation can deliberately hold or roll back the feed.

Use [the release skill](../../.agents/skills/release-desktop/SKILL.md) for daily operation and [Desktop release operations](../agents/desktop-release-operations.md) for credentials, recovery, and device acceptance.
