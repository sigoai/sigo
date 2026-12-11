# Official Service release artifacts

Automatic releases on main and manual forward releases use one credential-free build
for the candidate commit. The archive contains the Web assets, the compiled API and
Relay Workers, the deployment configurations, and the API's D1 SQL migrations.
Staging and production download the same immutable artifact from the same GitHub
Actions run. Each verifies the archive digest, candidate SHA, release mode, and build
origin before deployment. Compare the artifact ID and SHA-256 digest in the two job
summaries. The Cloudflare Worker version IDs are specific to each environment.

A manual forward release requires a candidate that supports the shared Official Service
Web build. Older commits emitted separate, environment-specific Web assets and lack the
dual-origin mode marker. The archive check rejects them. To ship old code through the
current release path, revert the relevant changes in a new commit on main. The
`rollback` action reactivates the recorded, verified Worker versions by ID. D1
migrations stay forward-only.

## Promotion flow

The Release workflow uses the same path for a green push to `main` and
`workflow_dispatch` with `action=release` on `main`. Manual dispatch requires the
full candidate SHA and a successful `ci-ok` job in its exact-SHA `main` push CI
run. Dispatch from the current workflow on `main` to retry a candidate after an
earlier release failed.

The release plan verifies that the candidate is on `main` and advances forward
from active production. The build is bound to the current workflow attempt and
the promotion uses its immutable artifact ID and digest. Per ADR-0041, browser
E2E, isolated real-Core, and hardware GPU suites run on nightly schedules and
`ci:full` PRs rather than blocking Official Service promotion; post-deploy smoke
checks and automatic rollback protect staging and production.

When active production runs a commit that is not an ancestor of `main` (for
example, after a repository history reset), automatic pushes fail closed. To
cut over explicitly, dispatch `action=release` on `main` with `rebaseline-from`
set to the exact 40-character active production SHA. The planner verifies that
`rebaseline-from` matches live production before building and promoting through
staging to production.

Promotion and rollback share the `release` concurrency group. The lock covers
staging through production, including environment approvals and smoke checks.
Before changing staging and again before applying any production migration, the
workflow checks that production still matches the snapshot used to plan the
release. Cloudflare deployment IDs detect redeploying or rolling back to the
same version. Production also checks that the staged artifact is still serving
in the same staging deployments. If either check fails, start a new dispatch or
rerun all jobs to obtain fresh build and staging results.

Forward releases capture exact Worker version IDs from Wrangler's structured
output. After deploying or rolling back, verification polls Cloudflare until
all three expected versions are active at 100% traffic. The public version
probes and smoke checks must pass, and the deployment IDs and versions must
still match afterward. A verification failure reports the affected Workers
and their expected and observed IDs when those IDs differ.

## Cloudflare credentials and baseline recovery

- Create the private, application-unbound R2 bucket `sigo-release-state` for
  the `production.json` baseline and the `rollback-staging.json` and
  `rollback-production.json` rollback records.
- Set repository secrets `CLOUDFLARE_RELEASE_ACCOUNT_ID` and
  `CLOUDFLARE_RELEASE_READ_TOKEN` for the Official Service account. The token
  requires Workers Scripts Read for the staging and production Workers,
  including the account script inventory, and Workers R2 Storage Read for the
  release state bucket. Planning and promotion rechecks use this read-only token.
- Keep `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` in the `staging` and
  `production` GitHub Environments. Both deploy tokens need permissions to
  deploy their Workers and routes and apply their D1 migrations, including any
  R2 bindings. Each deploy token needs R2 object read, list, and write access
  for its environment's rollback record. The production token also writes
  `production.json`. Use the same account ID as the read-only planner.
- Before switching on automated promotion, verify the new read credentials and
  the release workflow on the current definition. Avoid retrying historical
  workflow runs that predate the release gate. Dispatch from current `main`
  when releasing an earlier eligible candidate.

To reconcile a missing, legacy, or inconsistent record, the workflow needs a stable set of
three deployment IDs and active versions, matching Relay and API version
metadata, valid public version probes, and successful smoke tests. It records
that verified production set under the promotion lock before applying D1
migrations. Staging also establishes a complete, recoverable active set before
changing D1 or deploying a Worker. For a first release in either environment, the
Workers must be absent from the authenticated account inventory and all three
version URLs must return HTTP 404. The workflow records that empty state before
deploying. A partial deployment or an unreadable control plane blocks forward
promotion. If an interrupted first deployment leaves Workers without a verified
release, repair the environment before retrying.

Each environment's rollback record stores the active verified set and its
verified predecessor. The first promotion with this workflow verifies and saves
any existing active set before applying migrations. Legacy baseline records
describe a single production release, so a verified predecessor becomes available
after a subsequent successful promotion. An environment with only its first
successful release has no predecessor to roll back to.

When all Workers still serve the active recorded set, `action=rollback` restores
the recorded predecessor. If a failed or interrupted deploy left a different
set of Worker versions serving, the action recovers the last verified active set.
A retry after an interrupted rollback follows the same recorded target. A
successful rollback consumes the predecessor, and production records the restored
commit for future release planning. The rollback record can authorize recovery
during a read outage of `production.json`. Restore access to the rollback record
before retrying if that record cannot be read. If no verified target is available,
recovery requires independently verified release evidence with the three exact
Worker version IDs.
