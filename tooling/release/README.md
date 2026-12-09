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
`rollback` action can still reactivate previous Cloudflare Worker versions, including
versions deployed before artifact promotion. D1 migrations stay forward-only.

## Verification and promotion

The Release workflow uses the same path for a green push to `main` and
`workflow_dispatch` with `action=release` on `main`. Manual dispatch requires the
full candidate SHA and a successful `ci-ok` job in its exact-SHA `main` push CI
run. It also runs the release plan, even when that CI run already ran real-Core
or GPU checks. Dispatch from the current workflow on `main` to retry a candidate
after an earlier release failed.

The release plan compares the exact candidate with active production. Unreleased
changes from a failed or skipped run stay in that range. Before promotion,
GitHub Actions requires the planned fixture, isolated real-Core, and hardware GPU
jobs to pass. Every planned Web shard supplies an exact-SHA success proof for the
current workflow attempt. The build is bound to the same attempt and the
promotion uses its immutable artifact ID and digest.

Promotion and rollback share the `release` concurrency group. The lock covers
staging through production, including environment approvals and smoke checks.
Before changing staging and again before applying any production migration, the
workflow checks that production still matches the snapshot used to plan the
checks. Cloudflare deployment IDs detect redeploying or rolling back to the
same version. Production also checks that the staged artifact is still serving
in the same staging deployments. If either check fails, start a new dispatch or
rerun all jobs to obtain fresh verification, build, and staging results.

## Cloudflare credentials and baseline recovery

- Create the private, application-unbound R2 bucket `sigo-release-state` for
  the `production.json` release record.
- Set repository secrets `CLOUDFLARE_RELEASE_ACCOUNT_ID` and
  `CLOUDFLARE_RELEASE_READ_TOKEN` for the Official Service account. The token
  requires Workers Scripts Read for the staging and production Workers,
  including the account script inventory, and Workers R2 Storage Read for the
  release state bucket. Planning and promotion rechecks use this read-only token.
- Keep `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` in the `staging` and
  `production` GitHub Environments. Both deploy tokens need permissions to
  deploy their Workers and routes and apply their D1 migrations, including any
  R2 bindings. The production token also needs R2 object write access to the
  release record. Use the same account ID as the read-only planner.
- Before switching on automated promotion, verify the new read credentials and
  the release workflow on the current definition. Avoid retrying historical
  workflow runs that predate the release gate. Dispatch from current `main`
  when releasing an earlier eligible candidate.

A missing, legacy, or inconsistent record requires all Official Service release
suites. To reconcile an existing deployment, the workflow needs a stable set of
three deployment IDs and active versions, matching Relay and API version
metadata, valid public version probes, and successful smoke tests. It records
that verified production set under the promotion lock before applying D1
migrations. On a first release, the Workers must be absent from the authenticated
account inventory and all three version URLs must return HTTP 404. A partial
deployment or an unreadable control plane fails the plan. Confirm live production
and repair its state before dispatching another release. A verified rollback
updates the active record so later releases plan from the restored commit.
