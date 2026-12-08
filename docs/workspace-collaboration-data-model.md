# Workspace Collaboration Data Model

This historical schema proposal accompanies [the team Workspace proposal](./adr/0037-workspace-collaboration-authority-and-service-boundary.md). [ADR-0036](./adr/0036-personal-space-entitlement-and-service-split.md) defines the current Space ownership and service boundaries.

## Tables

| Table                      | Purpose                                                   | Key relationships                                                                                       |
| -------------------------- | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `accounts`                 | Identity within this Sigo service instance                | Stable ID; provider identities and sign-in sessions are owned by `apps/server`                          |
| `workspaces`               | Collaboration boundary and switcher entry                 | Stable ID and unique slug                                                                               |
| `workspace_memberships`    | Account membership, role, and revocation                  | Unique Workspace and Account pair; keep membership rows for historical attribution                      |
| `workspace_invitations`    | Expiring invitation and intended role                     | Workspace, inviter, normalized invitee identity, token hash, expiry, acceptance or revocation           |
| `projects`                 | Optional grouping of related work                         | One Workspace; unique slug within that Workspace                                                        |
| `tasks`                    | Canonical intent, acceptance criteria, and workflow state | One Workspace; optional Project and human owner from that Workspace                                     |
| `task_comments`            | Shared feedback and discussion                            | One Task; attributed to an authorized member or delegated Bot                                           |
| `task_external_refs`       | Links to externally owned work and code                   | One Task; provider, external resource identity, and URL                                                 |
| `workspace_bots`           | Stable Bot identity and shared configuration              | One Workspace; survives creator departure and Environment changes                                       |
| `bot_environment_bindings` | Environment authorization and binding history             | Workspace Bot, Environment reference, and binding state; at most one active binding per Bot             |
| `task_delegations`         | Authorization for a Bot to perform scoped work            | One Task, initiating membership, Workspace Bot, and revocation state                                    |
| `task_execution_attempts`  | Shared execution history                                  | One delegation, Task, and Environment binding; private execution referenced by opaque ID                |
| `delivery_revisions`       | Published, immutable versions of delivery evidence        | One Task; unique revision number within the Task; source revision or commit references where applicable |
| `delivery_artifacts`       | Published files and their provenance                      | One delivery revision; immutable R2 object key, content type, and checksum                              |
| `review_requests`          | A request for one member to review a delivery revision    | One revision and named Workspace reviewer                                                               |
| `review_decisions`         | The member's recorded response                            | One request at most; immutable attribution and outcome                                                  |
| `inbox_entries`            | Per-member action and triage state                        | One recipient membership; reference to the event or request that created the entry                      |
| `operation_receipts`       | Durable record for idempotent commands                    | Unique command ID within its authorization scope                                                        |
| `outbox_events`            | Committed work for asynchronous delivery                  | Stable event ID, delivery status, and retry timestamps                                                  |

## Integrity and Access

- Each Sigo service instance issues its own credentials. `apps/server` validates the issuer and intended audience before resolving the Account and its active Workspace membership. Relay validates credentials for transport admission, and Environment applies its own trust policy.
- Carry `workspace_id` through the collaboration aggregates. Use composite foreign keys for same-Workspace references. For example, `(workspace_id, project_id)` on `tasks` references `(workspace_id, id)` on `projects`, with `project_id` nullable. References among a Task, its revisions, and its reviews must also agree on the Task.
- Check active membership and role for every Workspace access. Check membership and permission again inside mutations whose correctness depends on concurrent revocation. Preserve historical attribution when access is revoked.
- Use one Task model for single-member and multi-member Workspaces. Explain the visibility of existing Workspace content when inviting a collaborator. Private Environment material becomes shared through explicit publication.
- Scope Bot execution credentials to the Task delegation, execution attempt, and active Environment binding. The server checks that binding and delegation before accepting shared writes. Environment authorization governs access to the computer, connector credentials, and private execution state.
- Rebinding a Workspace Bot revokes the old binding and makes the new binding eligible for new attempts once the Environment authorizes it. Keep prior attempts linked to the binding that ran them. Bot identity and shared history persist. Moving private state or granting access to credentials is a separate Environment operation.
- Keep object keys immutable and use private R2 storage. Upload under a fresh key and publish the D1 artifact reference after the object exists. Reconcile abandoned uploads separately. Enforce Workspace access when serving attachments.
- Use indexes led by the fields needed for Workspace task lists, assigned work, pending reviews, and member Inbox queries. Validate query plans and measure database contention before choosing a partitioning scheme.

## Review Consistency

Each Task has a current delivery revision. Publishing a new revision advances that pointer and closes open reviews of older revisions in one D1 batch. Historical decisions remain attached to their original revisions.

An accept or request-changes command must confirm that the reviewer is active, the request is open, and the requested revision is still current. Gate the decision, Task update, and outbox record on the same successful conditional command. A conditional statement that affects zero rows succeeds at the SQL level, so every dependent write must use the committed operation receipt or a matching guarded statement. A retried command returns its original result without creating a second decision. Acceptance and external merge authorization are independent commands.

Verify the race between publishing a new revision and accepting an older one, concurrent review submissions, access revocation during a mutation, cross-Workspace references, and retries after a response is lost.

## First Release

- Deploy hosted collaboration first. The deployment model treats the issuer, collaboration database, artifact bucket, and Relay as resources of one Sigo service instance.
- Import GitHub Issues, associate PRs, and read check results. Keep provider resource identifiers in `task_external_refs` so repeated imports can resolve the same source. GitHub owns merge execution and branch protection.
- Verify that a creator can leave a Workspace while its Bot and history remain, and that the old Environment binding can no longer publish results after the Bot is rebound.
