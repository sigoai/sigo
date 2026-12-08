---
status: superseded by ADR-0036
---

# Workspace Collaboration Authority and Service Boundary

This historical proposal documents the team Workspace model. [ADR-0036](./0036-personal-space-entitlement-and-service-split.md) cancels that product plan and defines the current service boundary.

Small teams need to coordinate and review work even when the computer executing it goes offline. The Workspace is the collaboration boundary for members, roles, invitations, projects, and tasks. Each Project belongs to one Workspace. A Task belongs to one Workspace and may be grouped into a Project in that Workspace.

## Decision

- `apps/server` owns Accounts, Workspace membership, and the collaboration API. It issues purpose-bound credentials for clients and Relay. Relay validates credentials for transport admission. Each Environment remains the authority for device trust and execution authorization.
- Workspace owns the canonical Task and shared collaboration history for both solo and team use. A new collaborator can start in a one-member Workspace and invite people into it. Existing Workspace content follows Workspace permissions, made explicit during invitation. The Task keeps its identity across execution attempts and Environment changes.
- Workspace owns each shared Bot's stable identity and published configuration. An authorized Environment hosts the Bot runtime and holds private execution details and credentials. Rebinding the Bot preserves its identity, Tasks, and review history. `herdr-core` owns terminal lifecycle.
- The collaboration backend may process shared Task content and explicitly published delivery evidence for Workspace search, review, and authorized Bot access. Shared content is encrypted in transit and at rest. Private Bot conversations, terminal output, unpublished code context, and execution credentials stay within the Environment trust boundary. Workspace membership does not grant Environment access.
- Deploy `apps/server` independently within the Sigo monorepo. It owns collaboration API operations and database migrations and has its own runtime identity and database permissions. Versioned contracts connect clients to the collaboration backend. Relay remains the transport for encrypted Environment traffic, and Companion remains the Environment runtime.
- Use one dedicated Cloudflare D1 database for Accounts and collaboration in `apps/server`, with Drizzle for schema and migrations, a TypeScript Hono Worker for the API, and private R2 storage for shared artifacts. Keep writes that must commit together in that database. Add Durable Objects when real-time fanout or measured coordination needs justify them.
- Manage collaboration access with Workspace Owner, Admin, and Member roles. Keep the Task's human responsibility separate from Bot delegation. Require one named reviewer per review request and bind the review decision to an immutable delivery revision.
- Ship hosted collaboration first. Design each Sigo service instance with its own issuer, data stores, and Relay so a self-hosted deployment can supply the same boundaries.
- The first GitHub integration imports Issues, links PRs, and reads check results. Sigo records the team's review decision. GitHub governs branch protection and merge execution. Other systems can be represented by external references.

See the [collaboration data model](../workspace-collaboration-data-model.md) for table relationships and integrity rules.

## Relationship to Existing Architecture

This decision defines the target architecture. It supersedes the account and Relay co-deployment decision in [ADR-0002](./0002-accounts-and-relay-replace-invites.md) and establishes Workspace authority for the product Task and shared Bot described in the [domain model](../domain-model.md#3-state-ownership). It narrows the scope of [ADR-0030](./0030-container-unified-bot-runtime-and-zero-knowledge-cloud-environments.md) for content deliberately shared with the Workspace. Relay and private Environment data retain their zero-knowledge boundary.
