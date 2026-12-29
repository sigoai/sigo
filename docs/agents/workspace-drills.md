# Workspace recovery drills

## Preconditions and schedule

Protection remains unverified until independent remote evidence exists (P4, P5). Use a private, reviewed checkout with Node 26 and frozen dependencies. Provision a dedicated Cloudflare account or equivalent isolated credentials for each staging run. Require fresh D1, Durable Object namespaces, buckets and synthetic identities. Deny production and shared staging resource IDs at the provisioning boundary. No production copies. Keep the [operator](workspace-operator.md) private.

Use a separate evidence account boundary. In the release account, create private R2 bucket `sigo-workspace-drills`. The capacity administrator records the approved positive integer limits as JSON `{rows, rooms, bytes}` at key `limits`. Restrict the scheduler to publishing reports and pointers through an independently managed writer. Only the administrator can change limits. Set a 90-day retention lock and expiry on `archive-`, and expire candidate pointers after 90 days. Keep the release read token read-only. Never grant Service, client, deployment or fault-injection identities write access. The trust root is independent R2 access control and the protected scheduler. Verify these restrictions with negative access checks before enabling promotion.

Install [the crontab](../../tooling/release/workspace-drills.crontab) on that scheduler and inject `CLOUDFLARE_ACCOUNT_ID` and a scoped `CLOUDFLARE_API_TOKEN` from its secret manager. Serialize each profile and candidate. Alert on every failure or missed invocation. Run small weekly, full monthly, and capacity quarterly. Schedule early repeats before 7, 31 and 90 days respectively, especially in longer quarters. Run all three before first promotion. Run a complete release profile against every candidate before staging, including Web-only updates because sync clients participate in recovery. Use the reviewed 40-character commit SHA.

```sh
node tooling/release/src/run-workspace-drill.ts release "$RELEASE_SHA"
```

The command marks the pointer unavailable before provisioning. It publishes a validated archive followed by its run ID only after cleanup succeeds. Both promotion stages independently read the policy, pointers and immutable reports before migrations or deployment. Expired or incomplete evidence blocks promotion. Resolve the incident, verify cleanup and rerun. A release run expires in seven days.

## Private site integration

The scheduler invokes the absolute executable `SIGO_DRILL_DRIVER` with one phase argument, JSON on stdin and one JSON result on stdout (64 KiB maximum). The driver runs with only HOME and PATH. Site-specific provisioning, console signatures, fault injection and authenticated client automation must be installed by the independent administrator. No public operator route or default credentials exist. Use a dedicated home and keychain. Enforce per-run resource ownership even on partial provisioning and cleanup. The runner never supplies a target URL. Each request includes schema 1, profile, environment `isolated-staging`, run UUID, candidate and seed.

- `provision` must independently verify the deployed SHA, isolated resources and synthetic accounts. Echo only run, candidate, environment, synthetic=true and dedicatedResources=true.
- Incident phases receive an incidentId and scenario. Seed a fresh target and control, start continuous traceable control writes and reads, and obtain a clean signed point. Inject the named fault. Return only workspaceId, pointId, operator and approver (distinct synthetic UUIDs), plus key for file repair. Keep the control running through verification. Small runs exercise write only.
- `operate` receives the exact statement object from [the operator driver](../../tooling/release/src/drill-operator.ts). Have the restricted console review, serialize, obtain separate signatures over the same bytes and POST to the private binding. Return parsed successful JSON only. Fail on denials, ambiguous replies or expired signatures. Reconcile ambiguous status through the runbook before repeating a drill. Never print signatures or content.
- `edit` creates and confirms a new visible Task after switching and before undo. Return JSON null. `verify` requires normal sign-in and read, write and reconnect with real Web, Desktop and CLI. Use isolated HOME, XDG and HC_SOCKET and [device locks](acceptance.md). Reconcile control sequence, content, grants and route. Return incident fields defined by [the strict evidence schema](../../tooling/release/src/workspace-drills.ts). The runner supplies id, point, pointDigest, operator and approver. For file-only repair record the fence, verified bytes, replacement and release times in the corresponding stage fields.
- `purge` permanently deletes the synthetic target. Immediately try the old manifest, pending candidate and undo branch. Verify physical cleanup of controlled copies, then return scale, limits, format, deleted, purged, purgeReceipt, barrierMs, captureP99Ms and protectedGapMs. `cleanup` must remove remaining owned resources even on failure and return a receipt digest. Configure an independent orphan monitor in case the runner dies.

## Incident observations

| Phase      | Required injection and independent verification                                                                                                                                            |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| write      | Damage a Task and multiple bodies under delayed projection. Compare block IDs, vectors, comments, history, previews, attachments and search. Verify the entire delayed-detection interval. |
| migration  | Apply a bad migration after export. Reject a damaged candidate or incomplete archive before selecting an intact point.                                                                     |
| empty      | Clear target objects and lose source data. Verify independent rebuild, stable identifiers, links, foreign keys and number limits.                                                          |
| d1         | Remove only target membership rows. Verify targeted repair and denial on a gap in revocation evidence.                                                                                     |
| file       | Remove one referenced source object. Verify byte digest and unchanged generation.                                                                                                          |
| revocation | Transfer ownership, remove a member, downgrade a Guest and revoke an invite. Probe old and new connections, HTTP, rooms and file URLs.                                                     |
| cursor     | Roll seq 92 back to 70 and grow to 92. Verify fresh snapshots across tabs, old clients, delayed frames and interrupted installs.                                                           |
| offline    | Edit offline with unsent, unknown and expired receipts. Verify review, one explicit reapplication and zero automatic replay.                                                               |
| undo       | Interrupt steps, reject expired approvals, reconcile a lost switch reply, preserve intervening edits and verify a higher generation with no repeated effects.                              |

All times are epoch milliseconds. Record verified clean state, first damage, detection, report, approval, freeze, build, switch, opening and independent client observations. Report RPO from clean state to damage, RTO from the earlier alarm to the last client success, actual rollback from restored state to damage, detection delay and full point-to-freeze impact. Require continuous editing at approved capacity with oldest supported format 1. Measure added confirmation latency and protection gaps. Abort capture at one second. Require a successful barrier below one second and p99 below 250 ms.

Receipts are SHA-256 digests of separately retained sanitized evidence indexed by run and incident ID. Store audit, client, control, denial, comparison, undo, purge and cleanup records for 90 days. Reconcile all digests at the independent site before returning observations. Never store content, raw keys, credentials or usable bookmarks. Local tests and fixture reports cannot establish staging readiness.
