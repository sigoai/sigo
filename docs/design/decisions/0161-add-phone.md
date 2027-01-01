---
id: 0161
title: Add phone confirms the Computer and follows its approval policy
group: Connection and account
date: 2026-12-20
---

# 0161 Add phone confirms the Computer and follows its approval policy

> 2026-12-22: [0167](./0167-settings-window-on-s2.md) changes where this lives. Add phone is one page of the Settings window, inside Devices, and the workbench's Add phone opens that page. There is no dialog over the workbench. The checks, the expiry, and the approval below stay.

> Amended by [0268](./0268-a-device-that-waits-stands-in-the-middle.md) (2027-01-01): the code is made when the page opens, and a waiting phone also opens a dialog in the middle of the main window.

## Background

Add phone is a shortcut from the local Computer to a specific Account and Computer on Mobile. The user needs to know which device was added, how to recover if setup fails, and what changing Accounts on the phone will do.

## Decision

- The workbench opens a centered NSH dialog for the local Computer. Account and devices opens the same flow inline in Settings. Reopening Add phone brings the current attempt into view. The dialog fits the owning window, uses a single column on narrow windows, keeps the close control and main action available, and restores keyboard focus after closing.
- Check that the Account session is usable and that this Computer is linked and reachable. Show the remedy before offering to create a code. Resume the flow when the prerequisite is restored. Show the Account, Service, and Computer before the person chooses "Create QR code".
- Show a scannable, single-use code once ready, with the actual expiry. Show "Get a new code" after expiry. Offer scanning from inside Sigo and an install-then-rescan path for iOS and Android. Installation does not carry a pending pairing attempt.
- On Mobile, show the target Account, Service, and Computer before proceeding. Reuse a valid session for the same Account and Service. For a signed-out phone, use "Sign in and connect". When connecting would change the active Account or Service, identify the current and target contexts and ask the person explicitly with "Switch account and connect". Activate the replacement only after the phone can open the Computer.
- If the Computer requires new-device approval, show the phone name and the matching Verification code in the current flow. The same request is available in the approval inbox. Before a request is submitted, closing Add phone ends the attempt and invalidates unused credentials. After submission, dismissal keeps the request available in the inbox until approval, denial, cancellation by the phone, or expiry.
- Show "Phone added" on Desktop when Access confirms device trust and show the phone name when available. Mobile opens the target Computer once it has an Access session. For declined, expired, revoked, or temporarily unavailable attempts, show the relevant next action and keep the visible state accurate.

## Rationale

The QR path removes credential entry. The Computer's approval setting still gives owners control over which phone gets access. A failed attempt preserves the phone's active Account and the Mac user's place in the workbench.

## Superseded decisions

- [0005](./0005-qr-scan-accelerator.md) specified immediate device trust after scanning. This decision keeps QR scanning as a shortcut and applies New-device approval to the resulting enrollment.
- [0158](./0158-desktop-native-settings-sections.md) and [0160](./0160-macos-settings-window.md) provide the Desktop presentation. [ADR-0092](../../adr/0092-one-enrollment-policy-for-new-devices.md) defines ownership and enrollment outcomes.

## Corresponding check rules

- Compare the updated DeskAddPhone and IOSPair boards with the implemented screens. Exercise both Desktop entry points, focus restoration, minimum window size, full screen, multiple displays, light and dark appearance, and VoiceOver.
- On physical iOS and Android devices with the packaged Mac app, scan a real code for immediate trust, approve a matching phone with New-device approval enabled, and verify that the target Computer opens. Exercise same-account reuse and confirm a different-account failure leaves the previous Account active.
- Test expired and cancelled codes, partial issuance, approval denial, and dismissal during issuance and after an approval request. Assert the outcome through public Account and Access interfaces.
