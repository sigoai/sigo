# Official Service release artifacts

`pnpm release:local` releases from a Mac with this same command
([ADR-0138](../../docs/adr/0138-a-mac-can-release-the-service.md), [skill](../../.agents/skills/release-local/SKILL.md)).
The rest of this page describes the releases that GitHub runs.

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

## Release notes for Earlier versions (SIGO-1434)

Before merging, confirm with the release owner that production Workspaces can lose
all previous markdown versions. The migration discards these versions and queues
their R2 bodies for deletion. A Worker rollback cannot recover them. Current content
stays intact. Each nonempty Document and Task description gets a
starting version on first load.

Publish Desktop before deploying the Service in the same rollout. Coordinate this
order before the automatic release on main. Older Desktop builds omit
`Sigo-Collab-Contract` and cannot handle the new response or HTTP 426. Anyone
seeing a history loading error on an older build should update Desktop.
See [ADR-0121](../../docs/adr/0121-document-revisions.md).

## Workspace recovery prerequisite

Before a Service release, provision the private file and backup Workers separately using
`apps/server/wrangler.files.jsonc` and `apps/server/wrangler.backups.jsonc`. Use separate
private buckets for each environment. Bind only the private service endpoints to the API.
Keep the independent random `POINT_SIGNING_KEY` secret (at least 32 bytes), point and
file buckets, and erasure privileges outside the online Service deployment identity.
Retain verification key access throughout the 30-day window. Restrict the release read
token to read-only access for the coverage bucket in addition to its existing permissions.
Verify the deployed bindings and denial of direct access before claiming protection.

Bootstrap existing Workspaces on a capture-capable release before permitting any destructive
migration. Verify the grant journal and complete an independent export on the old schema.
The five-minute scheduler writes `coverage.json` to `sigo-workspace-coverage[-staging]`.
The release command checks this private object before applying D1 migrations and deploying
the API, including releases that trigger lazy object migrations. Missing, failed, future or
15-minute-old evidence blocks Service promotion. Web-only releases skip this check.
The [first release with backups](#first-release-with-workspace-backups) is one exception.

The other is a release that repairs the backups themselves. Dispatch it by hand with
`accept-missing-coverage-for` set to the same full SHA as `sha`. It covers that dispatch and
production only, staging still needs ready coverage, and the job summary records it. The plan
refuses it when the release brings D1 migrations. Check for lazy Durable Object migrations
yourself, and keep another copy of the data until a new point is verified.

Route the backup Worker's coverage error logs to the incident responder. A ten-minute gap
raises an alert. At fifteen minutes the Worker records a durable incident and withholds release
readiness. Check the Workspace scope, capture contention, missing dependencies and journal
continuity, then verify a fresh sweep. Monitor absence of scheduler heartbeats independently.
Self-hosted operators must configure the equivalent bindings and monitoring before treating
their installation as verified. See the [storage dictionary](../../docs/agents/storage-dictionary.md#independent-workspace-recovery-points).

### First release with Workspace backups

The backup Worker binds `WorkspaceGrants` and reads `workspace_routes`. Both arrive with
the release that its coverage has to approve. The release command therefore skips the
coverage check when the live API lacks `SIGO_WORKSPACE_ISOLATION=1` and D1 holds no
Workspace, hidden ones included. An unreadable version or registry blocks the release.
Once an API with isolation is live, coverage is always required.

A Workspace created after this release enrolls itself: its grant journal starts at
`create`, and its first access requests the initial backup. No signed enrollment is
needed. The automatic and manual rollback both refuse the previous API, so fix a failed
release forward.

Complete all steps in staging before repeating them in production. Each deletion and
each production step needs the release owner's confirmation. In the candidate's checkout,
run `pnpm turbo run build --filter @sigo/server`, then run the commands from
`apps/server`. `ENV` is `staging` or `production`. `WORKER` is `sigo-workspace-backups`, with `-staging` appended in staging.

1. Confirm that the file Worker and the `files`, `points` and `coverage` buckets exist.
   The API also binds the backup Worker, so reserve its name with a placeholder that
   refuses every request:

   ```sh
   DIR=$(mktemp -d)
   echo 'export default { fetch: () => new Response(null, { status: 503 }) };' > "$DIR/index.js"
   echo '{"main":"index.js","compatibility_date":"2026-02-01","workers_dev":false,"preview_urls":false}' > "$DIR/wrangler.json"
   pnpm exec wrangler deploy --config "$DIR/wrangler.json" --name "$WORKER"
   ```

2. The release owner sets the signing key. The value stays when the real Worker replaces
   the placeholder:

   ```sh
   openssl rand -base64 48 | pnpm exec wrangler secret put POINT_SIGNING_KEY --name "$WORKER"
   ```

3. List the Workspaces with their Owners and members, and export what has to survive.
   Then delete them. D1 has no foreign keys to `workspaces` before migration 0045, so
   name every table. Delete `workspaces` first, or a trigger records member departures:

   ```sql
   DELETE FROM workspaces;
   DELETE FROM workspace_memberships;
   DELETE FROM workspace_member_events;
   DELETE FROM workspace_invitations;
   DELETE FROM workspace_invite_links;
   DELETE FROM workspace_key_aliases;
   DELETE FROM workspace_access_requests;
   DELETE FROM workspace_ownership_transfers;
   DELETE FROM workspace_explainer_departures;
   DELETE FROM workspace_mention_summaries;
   ```

   Their Durable Objects and R2 objects remain without a route to them.

4. Dispatch **Release** with `action=release`, `scope=service` and the candidate SHA. The
   run releases staging first. Its production job stops at the coverage check while
   production still has Workspaces. After production is emptied, start a new dispatch.
   Staging then needs ready coverage, so finish steps 5 and 6 there first.
5. Replace the placeholder with
   `pnpm exec wrangler deploy --config wrangler.backups.jsonc --env "$ENV"`. New
   Workspaces cannot open before this step.
6. Wait for the next five-minute sweep and run `action=inspect-coverage`. Create a
   Workspace, verify reads, writes and reconnecting, and check that coverage is `ready`
   again with its first point.

## Promotion flow

The Release workflow uses the same path for a green push to `main` and
`workflow_dispatch` with `action=release` on `main`. Manual dispatch requires the
full candidate SHA and a successful `ci-ok` job in its exact-SHA `main` push CI
run. Dispatch from the current workflow on `main` to retry a candidate after an
earlier release failed.

On a push to `main`, CI builds the artifact beside its checks
(`build-official-service.yml`). Nothing is authorized or deployed before `ci-ok`
passes. A manual dispatch, or a rerun of failed jobs, builds the artifact in the
Release workflow.

A release has two units: the Service (Relay and API) and Web. Both normally go out
together. When a change raises the Environment protocol, the `plan` job holds Web
until a published Desktop speaks it, and the Service goes out alone. A manual
dispatch can name one unit with `scope`. The production and rollback records keep
the commit of each unit, and a rollback undoes the last release, whichever units it
moved. The first release in an environment needs both. See
[Releases that raise a version](../../docs/agents/desktop-release-operations.md#releases-that-raise-a-version).

The release plan verifies that the candidate is approved on `main` and advances forward
from active production. The build is bound to the current workflow attempt and
the promotion uses its immutable artifact ID and digest. Per ADR-0041, browser
E2E, isolated real-Core, and hardware GPU suites run on nightly schedules and
`ci:full` PRs rather than blocking Official Service promotion; post-deploy smoke
checks and automatic rollback protect staging and production.

### Client release during the Workspace upgrade

The `release/workspace-v5` branch builds clients for the deployed Workspace protocol.
`tooling/check/client-release.json` on `main` pins the exact candidate and Service.
The client check compares the Service sources, migrations, bindings and Workspace
contracts with the deployed commit. It requires green CI, macOS and Desktop preview
on the pinned commit. Only a manual Web promotion from `main` can use this approval.
The archive contains only Web. The live Service must still match the approved SHA.

Once the Service accepts the newer clients, remove the approval and use the normal
release path. If production still serves the client branch's Web build, use its
exact SHA as `rebaseline-from` for the first Web release from `main`.

When active production runs a commit that is not an ancestor of `main` (for
example, after a repository history reset), automatic pushes fail closed. To
cut over explicitly, dispatch `action=release` on `main` with `rebaseline-from`
set to the exact 40-character active production SHA. The planner verifies that
`rebaseline-from` matches live production before building and promoting through
staging to production.

Every deployment and rollback, on GitHub or a Mac, holds `lock-staging.json` or
`lock-production.json` in `sigo-release-state`. A second run waits up to ten minutes for it.
A lock that a dead run left behind ends after 30 minutes.

Promotion and rollback on GitHub also share the `release` concurrency group. The lock covers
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
  the `production.json` baseline, the `rollback-staging.json` and
  `rollback-production.json` rollback records, and the release locks. The locks use the
  S3 API with the credentials that Cloudflare derives from the same API token.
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

## Public Explainer reader (`sigo-explainer-public`)

Public Explainer links are served by a separate Cloudflare Worker configured in
`apps/explainer-public/wrangler.jsonc`:

- **Staging:** `sigo-explainer-public-staging` on custom domain `pages.staging.sigo.sh`,
  binding `EXPLAINER_PUBLIC_CONTENT` (`sigo-explainers-public-staging`) and service
  binding `EXPLAINER_REPORT_INTAKE` -> `sigo-server-staging#ExplainerReportIntake`.
- **Production:** `sigo-explainer-public` on custom domain `pages.sigo.sh`,
  binding `EXPLAINER_PUBLIC_CONTENT` (`sigo-explainers-public`) and service
  binding `EXPLAINER_REPORT_INTAKE` -> `sigo-server#ExplainerReportIntake`.

Keep R2 public access disabled on both `sigo-explainers-public*` buckets so the Worker
is the sole HTTP reader and enforces CSP, sandboxing, and takedown checks.

### Deploy, rollback, and kill switches

1. **Deploy order:** apply `sigo-server` D1 migrations (including `explainer_reports`,
   `explainer_report_limits`, and `workspace_explainer_departures`) and deploy
   `sigo-server` first with `SIGO_PUBLIC_EXPLAINERS_ENABLED="false"` so the
   `ExplainerReportIntake` entrypoint is live without letting users approve links to an
   unprovisioned hostname. Next deploy `apps/explainer-public` (`wrangler deploy --env staging`
   / `--env production`) and verify `pages(.staging).sigo.sh` responds as expected. Only
   then flip `SIGO_PUBLIC_EXPLAINERS_ENABLED="true"` on `sigo-server`.
2. **Rollback:** reactivate the previous verified Worker version on
   `sigo-explainer-public` (or `sigo-explainer-public-staging`) via `wrangler versions deploy`,
   or engage the public-link kill switch below.
3. **Public-link kill switch (`SIGO_PUBLIC_EXPLAINERS_ENABLED`):** set
   `SIGO_PUBLIC_EXPLAINERS_ENABLED="false"` on both `sigo-explainer-public` and
   `sigo-server` to disable public links immediately (`/e/*` returns HTTP 404
   `This link is turned off`, public review/approval and `sigo explainer share --public`
   return 404, and report intake returns `"unavailable"`). Private Explainers and
   Workspace sharing remain unaffected.
4. **Full Explainer kill switch (`SIGO_EXPLAINERS_ENABLED`):** Explainers are enabled
   by default when `SIGO_EXPLAINERS_ENABLED` is unset. Set `SIGO_EXPLAINERS_ENABLED="false"`
   on `sigo-server` to disable all `/v1/explainers/*` routes and report intake.

### Separate registrable domain re-evaluation criteria (ADR-0075)

Because `pages.sigo.sh` shares the `sigo.sh` registrable domain with sign-in, the API,
Relay, and Desktop updates, operators must re-evaluate moving `sigo-explainer-public`
to a separate registrable domain:

- **Before public links are promoted widely**, or
- **Immediately upon the first blocklisting or phishing report.**

See [docs/agents/explainer-moderation.md](../../docs/agents/explainer-moderation.md)
for report review and takedown procedures.
