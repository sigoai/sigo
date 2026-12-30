---
status: accepted
---

# Personal Workspace Entitlement and Service Split

> **Revised 2026-12-30 by [ADR-0127](./0127-workspaces-are-billed-and-personal-features-are-free.md).** The entitlement belongs to the Workspace, not to its Owner's Account.

Date: 2026-12-06. Sigo serves individuals. The team SaaS milestone in SIGO-391 and its child tickets is canceled as a product plan. Workspace remains the shared container for Tasks, Documents, and Designs. A personal subscription funds its operation. This revises the ownership and billing rules in [ADR-0033](./0033-personal-accounts-and-boards.md), [ADR-0034](./0034-board-docs-and-designs.md), and [ADR-0035](./0035-space-and-project-terminology.md), which [ADR-0056](./0056-workspace-space-document-terminology.md) supersedes.

## Workspace ownership and entitlement

> **Revised 2026-12-09 by [ADR-0046](./0046-feature-plans-own-models-and-one-billing-channel.md).** A Workspace runs on its Owner's plan (Free, Pro, or Max). Free accounts can create up to 3 Workspaces, so creating Workspaces no longer needs a paid entitlement. Losing a plan freezes only what is over the new limits, with the Owner choosing what stays active. The single Owner and the transfer lifecycle below are unchanged, and the recipient's plan must fit the Workspace.

- Every Workspace has exactly one Owner. An Account with an active paid Workspace entitlement can create and operate its Workspaces. Billing belongs to the Account and is independent of Workspace membership count.
- Invited Accounts can participate as Members according to their permissions, including on the free plan. The Owner's entitlement governs the Workspace's write access. Membership still governs who may access its contents.
- When the Owner loses the entitlement, the Workspace becomes read-only. Existing members can view its content, and the Owner can export it. Content changes and new invitations pause until the Owner regains the entitlement.
- Ownership transfer and account deletion need explicit lifecycle rules. The proposed transfer requires the current Owner to initiate it and an eligible recipient to accept it, with ownership and the entitlement source changing together.

## Official Sigo service

> The public-origin rule below is superseded by [ADR-0040](./0040-separate-api-and-relay-origins.md): the API and Relay now have separate origins.

The official Service keeps one public origin and uses two independently deployable applications in the monorepo. `apps/server` owns Accounts, authentication, account-to-Environment links, credential issuance, and the product APIs and data for subscriptions, entitlements, and Workspaces. `apps/relay` owns live connections, connection status, and encrypted tunnels. Relay verifies credentials issued by `apps/server`. Environment Access remains the authority on device trust and revocation, and `herdr-core` owns terminal lifecycle.

1. **Split the official backend.** Move Accounts, authentication, and Environment linking to `apps/server`. Preserve the service origin, OAuth callback URLs, and credential issuer so existing sessions, linked computers, and trusted devices continue to work. Verify that users can sign in, discover linked computers, and reconnect through Relay. Preserve the existing one-click self-hosted account and cross-device access path during this milestone.
2. **Deliver Workspaces and their paid entitlement.** Add Workspace data and APIs and account-level entitlement enforcement to `apps/server`. This milestone can ship after the backend split has passed its own acceptance checks.

This changes the official single-Worker deployment in [ADR-0002](./0002-accounts-and-relay-replace-invites.md). The first milestone preserves the public Service contract while separating the deployables. The backend split can be verified using existing user flows, and the Workspace release can be evaluated on its own product behavior.
