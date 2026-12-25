---
status: accepted (amended by ADR-0087)
---

# Personal Access Tokens for CLI and Automation; Interactive Desktop Sign-in Stays OAuth

> Amended by [ADR-0087](./0087-native-desktop-workbench-on-nsh.md): in the Desktop app's embedded Web surface (which holds only a 15-minute Account JWT), personal access token creation is native-mediated: the Service refuses Account JWTs on PAT creation, the Web surface sends an intent over `sigo.desktop_bridge.v1`, and native shows a confirmation and calls the Service with the Keychain session credential.

Date: 2026-12-09. Decided by the owner.

Scripts, CI, the `sigo` CLI, and agents (including `pnpm dev:desktop --agent` against staging) need to sign into an account without a browser. We add **Personal access tokens**: created in Settings on Web or via native-mediated confirmation in Desktop Settings ([ADR-0087](./0087-native-desktop-workbench-on-nsh.md)), shown once, named, optionally expiring, revocable. Production desktop sign-in remains system-browser OAuth with PKCE via the `sh.sigo.desktop` scheme; a packaged desktop app ignores `SIGO_TOKEN`. Staging login backdoors, key-only account creation, and keypair/mnemonic sign-in were rejected.

## Decision

- **Own better-auth plugin, not `@better-auth/api-key`.** The api-key plugin defaults to 10 requests per key per day, writes to D1 on every verified request, reads only `x-api-key`, generates letters-only keys without a checksum, and lets a key-derived session create more keys. Disabling half its behavior costs more than a small `personalAccessToken` plugin in `contexts/accounts`.
- **Direct Bearer, no exchange.** Clients send `Authorization: Bearer sigo_pat_...`; the plugin routes by prefix, hashes, looks up D1, and yields an in-memory account session, so existing `AccountService.authenticate`, Bootstrap grants, and `/api/auth/token` work unchanged. No derived sessions exist, so revocation is a row delete and takes effect on the next API request (no cache). Already-issued Relay account JWTs stay valid for at most their 15-minute lifetime; accepted. An Account JWT records which credential minted it (`credential_source`), and one minted by a token passes only where both the token and an Account JWT pass, so exchanging a token never gets past a gate that refuses it. The claim also separates a session with proven app sign-in (`app_session`) from any other account session, such as one from `sigo login` (`session`), so a route that needs a signed-in app refuses a CLI session in either form ([ADR-0075](./0075-explainers.md)). The Service treats a JWT without a known source as minted by a token; Relay ignores the claim.
- **Full authority through an allowlist.** No scopes in v1. A token is accepted only on `/v1/*`, `/api/auth/get-session`, and `/api/auth/token`. Every other `/api/auth/*` route rejects it, so a leaked token cannot mint or renew tokens, change sign-in methods or email, revoke sessions, approve a Device code, issue an Add-device code, or delete the account. Future billing writes also exclude tokens by default. An allowlist is used because better-auth exposes many built-in routes by default.
- **Format.** `sigo_pat_` + 30 base62 random characters + 6 base62 CRC32 checksum characters. Stored as SHA-256 only (high-entropy secret, no slow hash needed); the list shows `sigo_pat_` plus 4 characters. The prefix is shared by all services; a token is only valid on the service that issued it. `scan-staged.sh` matches the pattern.
- **Lifecycle.** Expiration choices: 7, 30, 90 (default), 365 days, or `No expiry` (with a warning). No renew endpoint. Expired tokens stay listed as `Expired` until deleted. `lastUsedAt` is written at most every 5 minutes via `waitUntil`; no IP or user agent is stored. Invalid-token attempts are rate limited per IP. "Sign out everywhere" does not touch tokens. Deleting the account deletes its tokens. At most 50 active tokens per account.
- **Not a device.** A token is an account credential only; it never creates a `TrustedDevice`, and an account session still never becomes an `AccessSession` ([ADR-0002](./0002-accounts-and-relay-replace-invites.md)). A desktop signed in by token links its own environment with the environment key and is local owner there; opening other computers goes through Bootstrap grants and each environment's access policy. Revoking a token does not revoke device trust anywhere.
- **CLI credential storage** (revised by [ADR-0063](./0063-sigo-cli.md)). The original CLI used a Personal access token once to link an Environment without persisting it. The account-wide CLI can explicitly save a Personal access token in the system keychain for ongoing API access, independently of linking a Computer. Automation can supply `SIGO_TOKEN` for a process without persisting it. Token scope, server-side revocation, and Environment device trust continue to follow this ADR.

## Consequences

- Agent automation uses one human-created staging test account whose token lives in `.env.local`. Each worktree runs with its own `SIGO_STATE_DIR`, so it is a separate computer; removing a worktree unlinks it so the account's environment quota does not fill up.
- Mobile has no token management in v1.
- Joining the GitHub secret scanning partner program needs a public revocation endpoint and is deferred.
