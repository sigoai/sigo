---
status: accepted
---

# Targeted Release Verification

Maintainers can push directly to `main`. Pull requests automatically run targeted checks for early feedback. The commit being released must pass the checks required by the changes affecting its release. A full-suite PR label remains a manual override. This supersedes the part of [ADR-0041](./0041-ci-tiers-and-trunk-promotion.md) that leaves these release-critical checks to optional full-tier runs.

- Changes affecting Core protocol compatibility, PTY input or sizing, takeover, or the Companion or Relay paths carrying those behaviors require targeted functional tests against an isolated `herdr-core` before the affected Web or service release.
- Changes affecting GPU drawing, compositing, or an established frame budget require targeted hardware GPU checks before releasing a product that uses the affected renderer path.
- Changes affecting Electron, native menus or clipboard handling, or local Core integration trigger targeted Desktop E2E on pull requests. Desktop tags continue to require full Desktop E2E before packaging under [ADR-0043](./0043-desktop-release-publication.md).
- The nightly workflow runs the complete verification matrix. Routine changes can advance after their applicable checks pass, without waiting for unrelated real-Core, GPU, or Desktop jobs.

## Release baseline and promotion

Pull request planning compares the tested merge tree with its target base. Release planning compares the candidate with the version currently serving production for that release unit, as recorded by the trusted release workflow. The range includes every unreleased change, including changes from previous failed or skipped candidates. The Official Service uses the verified Relay, API, and Web version set as one release unit. Desktop publishes through its independent tag and verification workflow.

Both automatic and manual forward releases require verification for the candidate and its release range. Verification may run concurrently for multiple candidates. Promotion is serialized per release unit and rechecks the active baseline, so an out-of-date result cannot authorize a stale promotion. A changed baseline requires a new plan. A missing or inconsistent baseline requires full validation of the release unit and reconciliation with production before promotion. A verified rollback updates the active release record. Staging and production use the same verified release artifacts, with the existing smoke checks and rollback behavior.

For example, if a Relay change fails verification and the next commit only changes Web copy, that candidate still includes the unreleased Relay change and requires its real-Core checks.
