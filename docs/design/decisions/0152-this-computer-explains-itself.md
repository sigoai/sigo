---
id: 0152
title: "This computer explains itself: a failed start, degraded features, and the update that is needed show as plain rows, and a dot on Settings leads there"
group: Workbench details
date: 2026-12-17
---

# 0152 This computer explains itself: a failed start, degraded features, and the update that is needed show as plain rows, and a dot on Settings leads there

> 2026-12-17. Extends the This computer section of [Decision 0143](./0143-settings-forms-clarity.md). Implements the Settings part of [ADR-0068](../../adr/0068-host-daemon-recovery-and-runtime-convergence.md) and [ADR-0083](../../adr/0083-desktop-single-unix-socket-convergence.md) (SIGO-995).

## Background

Desktop already knew why the computer service did not answer, and which of its features were degraded, but This computer only said "Computer service needs attention". A person had to run `sigo doctor` to learn more, and a version mismatch looked like any other outage.

## Decision

### 1. One status row, then plain rows

- The first row of This computer is always the status and its one action (0143). What explains it follows as ordinary rows in the same group. There is no alert card and no coloured bar or background.
- Only the status title takes `status-attention`. Explanations stay `fg-muted`, and codes and commands are mono in `fg`.
- An action that fails is explained in the status row's second line, in `danger`, until the next attempt.

### 2. A failed start

- One row: "Sigo 0.4.0 failed to start 4 times", the recorded message, then the stable code and the time of the last failure. The time is absolute so it can be matched with the logs.
- Copy details copies one line for a bug report.
- Go online stays the accent action. The row also stays while the computer is offline by choice, because going online would hit the same failure.

### 3. Degraded features never interrupt

- The status stays "Computer service is running" and Go offline stays quiet. Each degraded module is one row: a `status-attention` dot and a name people know (Bots, Connected service), the message, the stable code, and the recovery action. Code, message and recovery action are the ones `sigo doctor` prints. A module without a name shows its ID.
- A recovery action that is a command reads "Run ..." and gets Copy command. Sigo never runs it: some of these commands delete a damaged store. A sentence is only read.
- The Settings button in the sidebar footer and General in the Settings navigation carry the notice dot that pending devices use. Nothing opens by itself, and no toast or banner appears.
- The list is read again when Settings opens, and every 5 seconds while it lists something, so a finished recovery clears it. A healthy computer is never polled.

### 4. A version mismatch names the side to update

> [Decision 0196](./0196-this-computer-updates-itself.md) replaces this for this computer: the app updates it by itself.

- "Desktop needs an update" with Update Desktop, or "This computer needs an update" with Update this computer. Neither reads as offline, and neither offers Go online.
- Update Desktop checks and downloads in one click. Restarting is a second click on the same button, Restart to update. A copy that cannot update itself says to install the latest Desktop, with no button.
- Update this computer installs the service bundled with Desktop, and the status reads "Updating this computer" meanwhile. If Desktop does not manage the service, the row says to run `sigo update`, and the action is Try again.

### 5. Settings instead of a blank window

> [Decision 0160](./0160-macos-settings-window.md) moves this startup recovery presentation into the main window's recovery view and makes the Settings window available on request.

- When the service does not answer within 10 seconds, the window shows Settings on its own (new board `DeskComputerOffline`): This computer, Updates, then Advanced. This computer comes first because it explains the window, and Updates is there because an update may be the fix.
- A mismatch that only the person can fix does not wait for the 10 seconds. The page reloads by itself once the service answers.

## Superseded old decisions

None. 0143's status copy and actions stay.

## Corresponding check rules

- `desktop-computer-status.test.tsx` covers every state, its action and the copied text. `workbench-startup.test.ts` covers the 10-second flow.
- The Gallery page `computer-service` draws each board state, with screenshot and axe checks.
- `desktop-computer-health.spec.ts` covers recovery from a failed start and the degraded list in Desktop.
