# Security Policy

## Supported versions

Sigo is currently under active pre-1.0 development. Security fixes are applied to the `main` branch and included in subsequent releases.

## Reporting a vulnerability

**Please do not report security vulnerabilities in public GitHub issues, pull requests, or discussions.**

Instead, please report them privately using **GitHub Private Vulnerability Reporting** (the **Security → Advisories → Report a vulnerability** flow on this repository).

When submitting a report, please include as much of the following as possible:

- A clear description of the vulnerability and the affected surface (for example: Host daemon, Relay Worker, Access authentication/session handling, Web/Desktop shell, Mobile app, or `herdr-core` bridge).
- Step-by-step reproduction instructions, a proof-of-concept script, or relevant logs (redacting any personal secrets or credentials).
- Potential impact and any preconditions required to exploit the issue.
- Suggested mitigations or patches, if you have them.

## Response and disclosure process

- **Acknowledgement**: Maintainers aim to acknowledge private reports within **3 business days**.
- **Triage and investigation**: We will verify the issue, determine affected components, and keep you updated as we prepare a fix.
- **Coordinated disclosure**: We ask that you allow a reasonable window to develop, test, and ship a fix before publishing details. Once fixed, we will publish a GitHub Security Advisory and credit the reporter unless you prefer to remain anonymous.

## Security model and high-priority scope

We are particularly interested in reports affecting Sigo's core security boundaries (see [docs/domain-model.md](./docs/domain-model.md) for architecture details):

- **Device trust and Access sessions**: Bypassing device enrollment, verification-code approval, grant redemption, challenge signatures, session cookies, or device revocation.
- **End-to-end encryption over Relay**: Issues allowing the Relay Worker or an untrusted third party to decrypt terminal streams, layout snapshots, or sealed push notification payloads.
- **Host daemon and local core boundary**: Unauthorized access to Host daemon APIs, cross-origin/loopback bypasses, path traversal, or command injection when opening terminals or inspecting Git worktrees.
- **Desktop (Electron) isolation**: Preload bridge escapes, custom protocol traversal, or remote content gaining unintended Node/IPC privileges.
- **Fail-closed verification**: Any path where signature, proof, origin, or session validation degrades to anonymous or lower-privilege access.

## Out of scope

- **Same-machine local core access**: By design, any local process running as the same OS user with direct `hc attach` access to `herdr-core` can interact with terminals independently of Sigo's Host daemon arbitration.
- Vulnerabilities requiring physical access to an already unlocked device with an active trusted session.
- Social engineering, phishing, or denial-of-service reports against third-party or self-hosted infrastructure without an underlying authentication or resource-exhaustion bug in Sigo itself.
