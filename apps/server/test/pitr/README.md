# Single Workspace PITR drill

SIGO-1516 exercises SQLite PITR on one staging WorkspaceStore and its initialized CollabRoom. A second Workspace is the control. Both use the server's Task mutation, Yjs, projection and sync snapshot code. The fixed synthetic roster replaces D1 reconciliation. This standalone Worker has no D1, R2, service, route or external namespace binding. It never accepts object names, data or bookmarks. Keep the Worker separate from the API.

P4 limits the drill to synthetic fixtures. P5 requires remote observations. A passing local test proves that the fixture works and that a failed restore keeps the gate closed. It cannot establish remote restore behavior, production isolation, backup coverage, client recovery or service readiness.

## Run in temporary staging

1. From the repository root run `pnpm exec turbo run build --filter='@sigo/server^...'` and `pnpm exec vitest run --project server apps/server/test/pitr/drill.test.ts`. Use the pinned Wrangler from `apps/server` for all subsequent commands.
2. Verify the authorized staging account with `pnpm exec wrangler whoami`. Generate a fresh unused name with `name="sigo-pitr-staging-$(openssl rand -hex 12)"`. Create a temporary file outside the checkout with mode 0600 containing JSON with one key `DRILL_TOKEN` and a random 32-byte hex value. Disable shell tracing. Keep the token out of logs and command arguments.
3. Deploy once with `pnpm exec wrangler deploy -c test/pitr/wrangler.json --name "$name" --secrets-file "$file"`. Record version and timestamp. Verify the reported workers.dev hostname against the chosen name and account. Only send HTTPS POST requests to that exact host, without redirects. Supply the token as a Bearer header from the temporary file in memory. An unauthenticated request must return 403.
4. Perform the requests below in order, one per phase, recording UTC times, HTTP statuses and redacted JSON. A separate request after the durable interruption checks that a mixed pair cannot be observed. Stop on any unexpected response. Never retry an uncertain write. Always perform cleanup in a finally block.
5. POST `/cleanup` and expect six cleared participants (two Stores, two rooms and two probes). The gate then clears its own bookmarks and phase. Delete just this fresh deployment with `pnpm exec wrangler delete -c test/pitr/wrangler.json --name "$name" --force`. Verify deletion, record the receipt and remove the secret file. Escalate any failed cleanup. Retain sanitized evidence for 90 days. Platform PITR history is outside the application cleanup proof.

| POST paths                          | Expected observation (200 unless specified)                                                                             |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `/seed`, `/target`                  | Clean and control digests from full snapshots and room sync.                                                            |
| `/freeze`, `/target`                | Target locked (423 on read). The gate serializes all drill commands.                                                    |
| `/damage`                           | Recheck settled projection, save exact bookmarks, inject a bad title and body under isolation and capture their digest. |
| `/interrupt`, `/target`, `/control` | Store restored, room still damaged, target returns 423 and control digest unchanged.                                    |
| `/resume`, `/target`                | Restore room, then match clean digest and permissions before unlocking.                                                 |
| `/undo`, `/target`                  | Both returned undo bookmarks reproduce the damaged digest.                                                              |
| `/empty`, `/rewrite`                | Separate probes attempt restore after deleteAll, with and without a subsequent write. Record failures as observations.  |

The digest covers the Task ID, title, projected description, snapshot sequence and full Yjs update. Each inspection checks the current Owner, Guest and nonmember roles, refuses nonmember room access and compares projected text with the rendered Yjs document. The control digest must remain stable after every phase. The drill exposes only these guarded inspection and operation endpoints. It cannot test existing production sockets, alarms during prolonged isolation, external callers or concurrent writers.
