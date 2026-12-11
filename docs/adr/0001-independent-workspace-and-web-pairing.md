---
status: accepted (pairing section superseded by ADR-0002)
---

> Invite-code pairing, `relay-link`, and direct HTTPS reverse-proxy connections have been superseded by [ADR-0002](./0002-accounts-and-relay-replace-invites.md); the repository and engineering scaffold decisions remain in effect.

# Independent Repository and Web Pairing

Sigo uses an independent repository with strict TypeScript, pnpm workspaces, Turbo task dependencies, lint enforcement, and a four-bucket package layout (`apps/`, `contexts/`, `packages/`, `tooling/`). The repository resolves its own dependencies and lockfile independently, and CI runs on GitHub-hosted runners.

Companion connects to an existing core over an explicitly configured Unix socket and reads `hello` and `terminal.list`. The catalog emits environment ID, core ID, terminal address, name, title, and status. The environment ID is persisted in Companion's state database, while core ID and terminal metadata come from core.

The environment owner generates a short-lived random invite on the machine running Companion. The browser stores a non-extractable P-256 private key in IndexedDB and proves key possession by signing challenges. Access consumes the invite, registers the public key fingerprint, and creates a session inside a single SQLite transaction. Session cookies use `HttpOnly` and `SameSite=Strict`, adding `Secure` and the `__Host-` prefix over HTTPS. Reading the catalog also requires signing a fresh single-use challenge with the paired device key, and signing out immediately deletes the active session.

Web and API share the same origin: loopback locally, or a user-managed HTTPS reverse proxy for remote access. This slice verifies pairing and catalog reads; live terminal views and input takeover follow in later slices.
