---
status: accepted
---

# A Desktop Release Publishes a Candidate That Already Passed

Date: 2026-12-26. Approved by the owner on 2026-12-26. Not in force yet: until the cutover under Delivery, [ADR-0043](./0043-desktop-release-publication.md) and the release evidence rules of [ADR-0093](./0093-event-driven-desktop-and-idle-release-gate.md) describe how a release works. At the cutover this ADR replaces "Candidate and tag" in ADR-0043 and amends the measuring windows, the waivers and the place of the gate in ADR-0093.

Publishing 0.1.32 took 109 minutes from the push of its commit. The same commit was compiled twice, once for an unsigned preview that was thrown away and once after the tag. The gates ran after the tag, and a tag cannot move, so a failed gate used up its version: of the seven versions 0.1.26 to 0.1.32, four never shipped. The Apple signing credentials were in the environment of the step that also ran the build scripts of third-party crates.

## Decision

A **candidate** is one signed and notarized package, bound to a version and to a commit on `main` by the SHA-256 of its files. Everything that can fail happens to the candidate. The tag `desktop-vX.Y.Z` only publishes it.

1. **Build (P2, P5).** One job compiles the Host daemon and the app from `main` for a chosen version. It holds no secret.
2. **Sign.** Another job checks the digests, signs, notarizes and staples. It compiles nothing, so no third-party build script runs next to a credential.
3. **Verify.** The candidate passes the upgrade gate ([ADR-0101](./0101-one-os-managed-daemon-that-follows-desktop.md)), the Desktop smoke test, the terminal control evidence ([ADR-0095](./0095-control-survives-channel-reconnect.md)) and the idle gate. Its commit has a green `ci-ok` and green macOS checks.
4. **Publish.** A maintainer pushes the tag. The workflow finds the candidate of that version and commit, checks its digests and publishes the same files.

### Rules

- **Every night a candidate is made from `main`**, and a maintainer can make one at any time. It uses the next version. Several candidates may use the same version; only the one that a tag publishes counts.
- **A candidate can be published for 7 days.** Its commit does not have to be the newest one on `main`, but its version and commit must not be older than what is published.
- **Signing needs no approval; publishing does.** The `desktop-signing` environment accepts `main`, because a nightly run has nobody to ask. The cost is that a malicious change on `main` could obtain a signed package. It still cannot reach the update feed without a tag, which only organization admins can create.
- **What ends up in a package is built from source or checked against a SHA-256 in the repository.** Release builds use no Actions cache and no `sccache`, because nothing proves what those return. The NSH CLI is compiled once by `nsh-cli.yml` and pinned in `apps/desktop/nsh-cli-prebuilt.json`.
- **Only infrastructure failures are retried**, at most 3 times, such as a hosted runner that was never assigned. A failed test makes the candidate unfit. After two nights without a fit candidate, Desktop features stop merging until there is one.
- **The idle gate measures 5 minutes in the four idle scenarios**: foreground idle terminal, menu-only Desktop, disconnected idle Host daemon, and connected Mobile while Desktop is closed. The other six show whether and how fast something recovers and measure 1 minute. The reference runs must show that 1 minute is stable enough before this applies.
- **The idle gate measures the automation build of the same commit** with the signed Host daemon, because release builds contain no measuring hooks. The release record says so. The upgrade gate runs the published files themselves.
- **There are no more waivers, with one exception.** A fix for a security problem or for data loss may skip the idle gate when its runner is unavailable. The reason is written in the public release notes. No other check can be skipped.
- **Latency limits are judged on the reference runner only.** Shared hosted runners check that the code works, not that it meets 1 ms.

## Consequences

- A usual release is expected to take about 5 minutes, and one that needs a new candidate about 75. Both are estimates; the first five releases calibrate them.
- The reference runner has to be online every night. If it is not, there is no candidate that night, which shows the problem before a release needs the runner.
- Hosted runners stay the free ones. Paid runners are considered after two weeks of measurements, if queues or slow machines are what keeps a candidate above 75 minutes.
- An NSH upgrade needs one run of `nsh-cli.yml` and a commit with the new SHA-256. Until then CI compiles the CLI as before.

## Rejected

- **Restoring the Actions cache in release jobs.** It would save the same minutes, but any run on `main` can write an entry and nothing checks it.
- **A person approving every signature.** Everyone who can push is an admin already, so it would stop the nightly run without adding a check.
- **Adding measuring hooks to release builds**, so that the idle gate measures the published app. Every user would carry a control endpoint for the sake of a test.

## Delivery

1. The Desktop smoke test is green, and the NSH CLI is prebuilt.
2. The candidate workflow exists next to the tagged one and signs from `main`.
3. The idle gate uses the shorter windows. Three reference runs are recorded and the maintainer has signed off the limits.
4. The first candidate that passes everything replaces the old path in one change: the preview, the build after the tag and `release-waiver.ts` are deleted. (The signed rehearsal was removed earlier, on 2026-12-28.) 0.1.33 still uses the old path, under the third waiver of ADR-0093; a later version is the first one released this way.
