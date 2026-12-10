---
id: 0110
title: "iOS boundary states closure: welcome sample caption, no-computer download share, inline Unsent with Projects terminology, and offline Inbox metadata cache"
group: Mobile (decided 2026-12-10)
date: 2026-12-10
---

# 0110 iOS boundary states closure: welcome sample caption, no-computer download share, inline Unsent with Projects terminology, and offline Inbox metadata cache

> 2026-12-10: settles the four remaining `partial` iOS exception and boundary state boards (`IOSStateEmpty`, `IOSStateNoMachine`, `IOSStateReconnect`, `IOSStateOffline`) so each closes to `implemented` with zero `legacyDeviations` and zero long-lived `exceptions`.

## Background

Four iOS exception and boundary state boards remained `partial` in `docs/design/manifest.json` with legacy deviations carried over from earlier tickets (`SIGO-208`, `SIGO-217`, `SIGO-207`, `SIGO-221`):

- [`IOSStateEmpty`](../IOSStateEmpty.dc.html): the mobile welcome screen added an explicit caption above the sample card so signed-out users do not mistake preview rows for real pending agents, while the board omitted that caption.
- [`IOSStateNoMachine`](../IOSStateNoMachine.dc.html): the desktop download-share row was previously deferred until desktop installers shipped, the signed-in 0-computer `Inbox` screen fell back to a static empty state with no actions, and the board lacked the `Enter device code from computer` row while still using the non-canonical phrase `short code`.
- [`IOSStateReconnect`](../IOSStateReconnect.dc.html): the disconnected `Unsent` label rendered outside the input capsule as a warning tag instead of inline inside the capsule, draft read-only vs. editable rules across terminal failure scopes needed formal closure, and user-facing local terminal list copy across Mobile still mixed legacy `Spaces` with canonical `Projects` ([ADR-0035](../../adr/0035-space-and-project-terminology.md)).
- [`IOSStateOffline`](../IOSStateOffline.dc.html): cold-starting Mobile against an offline Computer showed no `last known state` entries in `Inbox`, offline rows still exposed live prompt text, status tags, and live status dots, and the legacy deviation blurred the ownership boundary between Inbox metadata snapshots and terminal screen bytes.

## Decision

### 1. Welcome sample preview ([`IOSStateEmpty`](../IOSStateEmpty.dc.html))

- Keep the caption `Example · Your agents will appear here after signing in` above the sample summary card and sync it into `IOSStateEmpty.dc.html` using existing subtle label typography (`var(--fg-subtle)`, `13px` / `18px`, `8px` gap above the card).
- Keep the sample summary card itself decorative and non-interactive, hidden from assistive technology (`aria-hidden="true"` on the board; `accessibilityElementsHidden` and `importantForAccessibility="no-hide-descendants"` on Mobile) so VoiceOver and TalkBack announce the example caption without reading fictional agent rows.

### 2. No computer yet ([`IOSStateNoMachine`](../IOSStateNoMachine.dc.html))

- Implement the top grouped row `Send the download link to your computer` (subtitle `macOS · Windows · Linux desktop`, leading accent-filled download icon tile) using the shared latest desktop release URL (`https://github.com/sigoai/sigo/releases/latest`), matching Web and available on both official and self-hosted Services.
- Tapping the row opens the native OS Share Sheet (passing distinct `url` and concise `message` on iOS; embedding the URL in `message` on Android). If the share sheet throws, fall back to copying the URL to the clipboard with temporary `Copied link` feedback.
- Retain `Server has no GUI` (`sigo login` one-tap copy) and `Enter device code from computer` (navigating to the `Device code` confirmation flow) in the same grouped card, sync the third row into `IOSStateNoMachine.dc.html`, and update the footnote terminology from `short code` to `device code` (`CLI sign-in shows a device code. Confirm it on this iPhone.`, or `phone` on Android).
- Reuse this complete zero-computer guide whenever a signed-in account has zero Computers on both the default `Inbox` screen (replacing the static empty state) and the Computers management screen (which retains account details, `Sign out`, and `Delete account` below the guide).

### 3. Terminal disconnect and reconnect ([`IOSStateReconnect`](../IOSStateReconnect.dc.html))

- Move the `Unsent` indicator inside `ChatComposer`'s input capsule to the left of the disabled Send button via an optional inline `statusLabel` prop, keeping the draft-protection explanation above the capsule and removing the redundant external `Unsent` warning tag.
- Formalize per-state draft handling:
  - Transient disconnects and reconnecting states (`disconnected`, `failed`, `reconnecting`, and recoverable failure scopes) keep the draft editable while Send stays disabled, and never auto-replay unsent drafts after reconnection.
  - Non-recoverable terminal invalidation (`unavailable`) and remote identity mismatch (`identityMismatch`) lock an existing draft read-only for inspection or copy and hide the composer completely when no draft exists.
- Keep all four failure-scope banners (`transport`, `local_core`, `machine_target` including `identityMismatch`, and `pane`) plus the `reconnecting` state with real 24-hour `HH:MM` last-frame timestamps, aligned to the board's attention-dim banner geometry and copy.
- Replace remaining user-facing `Spaces` copy for local terminal lists across Mobile (bottom tab bar, reconnect banner action, draft notices, terminal overflow menu, Project detail navigation, and Inbox revocation/approval prompts) with canonical `Projects` terminology per `GLOSSARY.md` and [ADR-0035](../../adr/0035-space-and-project-terminology.md).

### 4. Computer offline ([`IOSStateOffline`](../IOSStateOffline.dc.html))

- Terminal screen bytes and scrollback remain strictly owned by `herdr-core` and are never persisted to mobile storage or uploaded to the cloud. Cold-starting an offline terminal shows the disconnect banner and an honest `No terminal frame yet` empty state rather than stale persisted terminal output.
- Support cold-start `last known state` rows in `Inbox` via an on-device desensitized metadata cache (`sigo.inbox-snapshot.v1.*` in Expo SQLite KV Store) injected into `AccountInboxStore` through an optional cache port:
  - Persist only an explicit display-field whitelist (`savedAt` and per-entry reference, title truncated to 120 characters, group, state, agent/kind, directory basename only, progress, timestamps, turn, parent reference, detached flag, and Inbox mark); never persist prompt bodies (`message`), `request` payloads, full paths, `handoff`, `fallback`, or terminal bytes.
  - Enforce a per-Computer cap of 50 entries and 32 KiB serialized size (evicting oldest `idle` entries first) and a 7-day TTL on read (discarding and deleting expired or malformed records).
  - Isolate cache keys by `(serviceOrigin, environmentId)` and wire erasure into the mobile access-scope coordinator (`mobileAccess`) so sign-out, account deletion, Computer removal, and single-Computer `AccessRefused` fail-closed erase only the affected scope.
- Align offline Inbox rows with `IOSStateOffline.dc.html`: hide prompt text, status tags, amber attention rings, unread bold emphasis, and live status dots, showing only the dimmed icon, title, and `status · folder · computer` metadata on non-interactive rows above `Open the terminal and take action once reconnected.`. Native bottom tab navigation continues to follow [0018](./0018-platform-visual-style.md).

## Rationale

- Syncing the welcome example caption back into `IOSStateEmpty` removes an artificial board-vs-code drift while preserving clarity for sighted and screen-reader users alike.
- Desktop releases now ship macOS, Windows, and Linux artifacts, so closing `IOSStateNoMachine` removes a dead-end onboarding state for newly signed-in phone users while keeping CLI device-code pairing first-class.
- Keeping drafts editable (never auto-replayed) during transient disconnects and locking them read-only only when the terminal or remote identity is no longer valid matches safety principle 10 without trapping user text; putting `Unsent` inside the capsule matches the board cleanly.
- Separating desensitized Inbox metadata caching from terminal screen bytes gives useful cold-start offline context without leaking terminal content onto phone disk or violating `herdr-core` authority.

## Superseded old decisions

None. Complements [0018](./0018-platform-visual-style.md), [0060](./0060-mobile-inbox-density-and-terminal-input.md), and [0061](./0061-mobile-space-detail-look-no-demo.md); adheres to [ADR-0029](../../adr/0029-english-only-product-and-terminology.md), [ADR-0035](../../adr/0035-space-and-project-terminology.md), and [ADR-0042](../../adr/0042-client-state-management.md).

## Corresponding check rules

Verified by `pnpm design:check`, `pnpm design:render` / `pnpm design:render:twice`, mobile unit tests covering accessibility, share fallback, composer draft states, `Projects` copy, and fail-closed offline cache erasure, plus iOS Simulator light/dark side-by-side visual review against rendered board PNGs for [`IOSStateEmpty`](../IOSStateEmpty.dc.html), [`IOSStateNoMachine`](../IOSStateNoMachine.dc.html), [`IOSStateReconnect`](../IOSStateReconnect.dc.html), and [`IOSStateOffline`](../IOSStateOffline.dc.html).
