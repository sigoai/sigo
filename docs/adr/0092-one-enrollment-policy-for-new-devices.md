---
status: accepted (default policy changed by ADR-0098)
---

# Apply AccessPolicy to all new-device enrollment

Date: 2026-12-20. Builds on [ADR-0066](./0066-one-secure-channel-per-device-and-environment.md). The user experience is specified in [Decision 0161](../design/decisions/0161-add-phone.md).

> [ADR-0098](./0098-web-workbench-through-the-relay.md) turns New-device approval on by default for every device kind. The enrollment path below is unchanged.

## Decision

The Host daemon applies the Environment's current AccessPolicy when enrolling a new device, including when the device presents an Add-device code. The Local owner authorizes creating a code for a named Account and Computer. When approval is required, the user confirms the particular phone after matching its Verification code. Both normal Account enrollment and Add phone use the existing Access approval path. An already Trusted device retains its trust, and revocation takes precedence over either enrollment path.

Accounts owns Account sign-in. Access owns enrollment and the authoritative outcome on the Computer. Expose pending approval, completed enrollment, and terminal failure to the initiating desktop flow through the owner Access interface. Desktop may report "Phone added" after Access confirms trust. Mobile opens the selected Computer after its own Access session is ready.

The Rust desktop client owns the short-lived attempt across the Account and Host calls. It exposes typed user actions and a render snapshot through the thin NSH extension. The two Desktop entry points share one attempt for the same Account, Service, and Environment. NSH supplies the presentation and event handling. Use the existing Account and Access clients, typed errors, and scoped cancellation with explicit cleanup, following [ADR-0082](./0082-rust-crate-dag-and-structured-concurrency.md) and [ADR-0087](./0087-native-desktop-workbench-on-nsh.md).

## Rationale

Issuing a QR code authorizes a person to begin enrollment, before the Mac knows which device will scan it. A policy that requires approval gives the owner a chance to identify that device. Immediate trust keeps the everyday scan flow short. Applying the policy in Access makes the outcome consistent across entry points and keeps Account sign-in independent of device trust.

## Consequences

- Access owns the outcome when redemption, cancellation, approval, or revocation overlap. Closing Add phone invalidates unused credentials. An enrollment already submitted for approval stays available in the existing approval inbox. Closing a completed attempt leaves the enrolled device in the device list.
- A partially issued or superseded attempt cleans up unused credentials. The UI leaves immediately on dismissal. The attempt tracks cleanup until it completes or the credentials expire.
- Mobile keeps any replacement Account session scoped to the attempt and makes it active after the target Computer is accessible. Cancelled or unsuccessful attempts leave the active Account and Service in place. Transient failures may resume the same attempt.
- The cutover updates the Host daemon, Desktop, Mobile, and other callers of the affected Access contract together. Mixed-version behavior must preserve the approval rule or clearly request an update.
