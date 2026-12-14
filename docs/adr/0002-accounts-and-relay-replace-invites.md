---
status: accepted
---

# Accounts and Relay Replace Invite Codes

> The per-request Relay transport and cookie Access session in item 4 were superseded by one authenticated Secure channel per device and Environment. Account and Environment trust remain separate. See [ADR-0066](./0066-one-secure-channel-per-device-and-environment.md).

> The parts of item 8 covering "removing Companion's local Web UI" and "Desktop's direct local core discovery path" were superseded by [ADR-0014](./0014-one-environment-service-per-computer.md): Companion again serves the local workbench over loopback with a local credential (without restoring invite pairing), and Desktop views the local core through Companion as the local owner so it still works without signing in.

> [ADR-0036](./0036-personal-workspace-entitlement-and-service-split.md) revises the official deployment in item 1 and moves credential issuance in item 4 to `apps/server`. It preserves the Environment trust boundary and the existing self-hosted access path during the split.

User feedback showed that setting up mobile access via SSH, Tailscale, reverse proxies, and invite codes was too much friction. Cross-device access therefore moves to a single model—**better-auth accounts + end-to-end encrypted relay**: signing in to the same account shows your computers, and a relay-signed one-time `BootstrapGrant` replaces invite codes. Account and environment remain two separate trust boundaries, with final device trust and revocation staying on the environment. Onboarding becomes comparable to t3code while preserving the security floor: even if an account is compromised, enabling **New-device approval** blocks an attacker from entering the environment. See the Connectivity & Accounts section of [docs/design/README.md](../design/README.md) and the external research in [better-auth on Cloudflare](../research/better-auth-cloudflare.md).

## Decision

1. **Deployment**: better-auth and the relay run in the same Cloudflare Worker. Accounts, sessions, device codes, and `EnvironmentLink` live in D1 (accessed via Drizzle; see [ADR-0003](./0003-drizzle-on-d1.md)). Each environment gets one `EnvironmentRelay` Durable Object that manages only connections and tunnels, verifying account JWTs locally via JWKS. All clients (Web, Desktop, Mobile, CLI) use Bearer sessions instead of cross-origin cookies. The static Web site is hosted separately from the Worker, and the Worker never serves frontend code—otherwise a compromised relay could swap the scripts holding device keys.
2. **Trust boundaries**: an `AccountSession` can never act as an `AccessSession`. An account can only exchange for a `BootstrapGrant` (a dedicated-`typ` JWT valid for 60 seconds, with `aud` set to one `environmentId`, `cnf` bound to the device public key fingerprint, and a unique `jti`). The environment verifies the grant against its linked service's JWKS and then applies its local `AccessPolicy` to decide whether to trust immediately or require approval. Both `AccessPolicy` and revocation records live exclusively on the environment and cannot be altered by the cloud.
3. **Linking an environment**: after signing in via the desktop app or `sigo login` (device code), Companion registers an `EnvironmentLink` with its environment identity key. On subsequent relay connections, it signs a relay challenge with its environment private key to prove identity. `SIGO_ACCOUNTS`, discovery/connector shared secrets, and `relay-link` are all removed.
4. **Grant redemption flow**:
   1. A device requests a grant using its non-extractable key (iOS/Android secure storage, or non-extractable IndexedDB P-256 in browsers) and its account session.
   2. The relay checks that the session's account owns the `EnvironmentLink`, then signs the grant.
   3. The device completes an end-to-end encrypted handshake with the environment over the relay and presents the grant and proof of key possession inside the encrypted channel.
   4. Access atomically records the spent `jti` and creates either a `TrustedDevice` + `AccessSession` or a `PendingApproval`.

   Thereafter, the device connects directly using its own device key without requesting another grant.

5. **New devices**: by default, new devices signed into the same account are trusted immediately; the environment pushes a "new device connected" notice where the user can confirm or revoke. When **New-device approval** is enabled, both the new device and the approving side show a verification code derived from the environment public key, device public key, and handshake transcript (SAS), valid for 10 minutes and approvable locally or from any trusted device. The verification code blocks both forged grants and a man-in-the-middle substituting the environment public key.
6. **QR code (`Add phone`)**: the QR code displayed locally on the computer is issued by the environment and carries an `AddDeviceTicket` (5 minutes, single-use), service origin, environment public key fingerprint, and a one-time account sign-in handoff token. Confirming on the phone grants both account sign-in and device trust in one step. Because the user is physically at the computer, no separate verification code is required even when approval is on, and carrying the environment public key fingerprint in the QR code prevents man-in-the-middle attacks.
7. **Self-hosting**: self-hosting is one-click deployment of the same Worker to the user's own Cloudflare account (D1 + Durable Objects). Clients can switch between official and custom services on the sign-in screen by fetching `/.well-known/sigo`. Accounts and environments belong strictly to one service. Docker support is deferred.
8. **Migration**: no long-term coexistence. Web switches to accounts first while removing `SIGO_ACCOUNTS` and `relay-link`; when mobile switches to accounts and relay, invite codes, `PairingInvite`, and Companion's local pairing UI are deleted and tests switch to local grant-signing fixtures. Desktop's direct local core path stays independent of Access so local usage works without signing in.
9. **Direct connections**: WebRTC direct transport comes last, after the relay path works across all three platforms and latency has been measured. Direct connections swap only the transport layer—end-to-end encryption and domain models stay unchanged, and low-latency LAN access comes automatically without separate LAN pairing.

## Considered options

- **Treat `AccountSession` directly as environment login (no grant)**: simplest, but compromising the account service compromises every environment with no way for users to harden local trust. Rejected.
- **Deploy better-auth separately or inside a Durable Object**: no official DO SQLite adapter exists, and separate deployment forces self-hosters to manage two units. Rejected.
- **Cross-subdomain cookies**: requires Web and service to share a parent domain, which is awkward for self-hosters, and mobile/CLI need Bearer anyway. Rejected.
- **Require approval for new devices by default**: safer, but conflicts with the "sign in and immediately see your computers" goal. Exposing it as an environment-side toggle lets users choose.
- **Maintain invites and accounts in parallel**: doubles maintenance cost across Access, tests, and skills. Rejected.

## Consequences

- In default mode, an environment trusts its linked service. If the service is compromised, an attacker could mint grants or substitute the environment public key as a MITM. Users still receive a "new device connected" notice and can revoke; users needing stronger guarantees can enable **New-device approval** or use QR onboarding.
- Because iOS offers GitHub/Google sign-in, App Store Review Guideline 4.8 requires offering Sign in with Apple as well, and 5.1.1(v) requires in-app account deletion that revokes Apple tokens. Since better-auth does not implement Apple token revocation, Sigo implements it directly.
- Self-hosted services could technically verify the official app's Apple/Google native `idToken` (whose `aud` is a public bundle ID or client ID), but client-supplied nonces do not prevent cross-service replay. Native one-tap therefore stays restricted to the official service, while self-hosted services use browser OAuth (details in [Self-Hosted Service](../self-host.md); not verified on hardware). Self-hosters register their own GitHub/Google OAuth apps.
- Verification codes have only 40 bits of entropy, so neither side may choose its input after seeing the other side's input. Initially (SIGO-44), the handshake transcript used only the environment's unauthenticated grant challenge, letting a compromised service fetch a real challenge first and grind device keys offline. Following the SIGO-35 review (amended 2026-11-25), the protocol uses a commitment scheme: after pinning the environment public key, the device generates a nonce, commits to `(devicePublicKey, nonce)` when requesting the grant challenge, and reveals the nonce on redemption; the code is derived from `(envPublicKey, devicePublicKey, grantChallenge, nonce)` (`verificationCodeMessage`). Both sides are now bound before seeing the other's randomness, leaving only a single 2^-40 guess.
- The relay observes environment IDs, online status, traffic volume, and timing, but never sees terminal contents.
- Push forwarding via the official gateway and agent status projection are out of scope for this ADR.
