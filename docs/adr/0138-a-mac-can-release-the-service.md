---
status: accepted
---

# A Mac Can Release the Service

Date: 2027-01-02. The owner asked for a release of Web and the Service that does not depend on CI, and approved this design. It adds an exception to decisions 1 and 2 of [ADR-0041](./0041-ci-tiers-and-trunk-promotion.md): `ci-ok` gates the release that CI makes, not this one.

A push to `main` takes 12 minutes to reach production when everything goes well. About 9 of them are checks, and the slowest ones cover Rust code that neither Web nor the Workers contain. A failure in any of them holds a Web fix back.

## Decision

1. **`pnpm release:local` deploys a commit of `main` from a maintainer's Mac (P1).** It neither reads nor waits for CI. The commit has to be on `origin/main`, so what is live always has a public source.
2. **Its own checks gate it, and none can be skipped (P5).** They are the types, the Workspace sync contract, and the tests of what ships: Web with its terminal engine, the Service, the Relay and the built artifacts. Rust, mobile, CLI, the self-host bundle, lint and the other unit tests stay with CI, which runs after the push as before.
3. **The deployment is the same code (P3, P4).** `tooling/release` of the released commit migrates, deploys, verifies and rolls back: staging first, then the same archive to production. A release names the run that built it, either a GitHub run or `local-<time>`, and only that run can deploy it. `/version` shows which one it was.
4. **One lock for each environment, in `sigo-release-state` (P2).** The GitHub concurrency group cannot see a Mac. Every deployment and rollback now takes `lock-<environment>.json` with a conditional write, wherever it runs. A lock older than 30 minutes belongs to a run that died, and the next run takes it over. A run stops deploying 25 minutes after it took the lock, so that a Mac that slept does not go on.
5. **CI leaves out what production has already (P1).** The release after a push ends green when production has its commit or a later one. Before, an older commit failed there.
6. **Builds and checks never see a credential.** The Cloudflare tokens are in the macOS keychain. Only the release command gets them, and only the one of its environment.

## Consequences

- A defect that only the remaining CI checks find can reach production. Health checks and the automatic rollback stay, and the same commit goes red in CI afterwards.
- A Mac holds the authority to deploy to production. A program that runs as that person can ask the keychain for it. The items trust no program, so macOS asks the person each time.
- The lock needs the S3 API of R2, the only one that documents atomic conditional writes. Its credentials derive from the same API token.
- The archive is built on macOS instead of Linux. The first release from a Mac goes to staging only.
- A Desktop release still requires `ci-ok`.

## Considered Options

- **Fewer checks before the CI release.** The build on GitHub takes more than 5 minutes, and queues add to that.
- **A GitHub run that deploys an archive from the Mac.** It keeps the tokens on GitHub, but needs a path for uploads that GitHub trusts, and waits for two runners.
- **`wrangler deploy` by hand.** It leaves no release record, so the next release from CI refuses to start.
