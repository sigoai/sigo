---
id: 0118
title: "Mobile navigation: Root Tabs with native Push detail stack, clean cold start to Inbox, and per-terminal in-memory drafts"
group: Mobile (decided 2026-12-11)
date: 2026-12-11
---

# 0118 Mobile navigation: Root Tabs with native Push detail stack, clean cold start to Inbox, and per-terminal in-memory drafts

> Partly superseded by [0126](./0126-mobile-native-pinned-navigation-bars.md) (2026-12-11): the hidden-header clause in §2 gives way to pinned native navigation bars; the rest of this decision stands.

> Amended by [0235](./0235-wide-screens-put-the-list-beside-what-is-open.md) (2026-12-29): two columns from 740pt, the phone's list at the left, and the iPad starts with the first agent that needs you.

> 2026-12-11: replaces the legacy "Home overlays Terminal" phone shell (`Back to terminal` header bar and persisted `sigo.last-terminal-link` cold-start restore) with a standard native Root Tabs -> Push detail stack, clean cold starts, and per-terminal in-memory drafts (`SIGO-612`).

## Background

The original mobile shell kept a single `TerminalScreen` mounted underneath `HomeTabs` and toggled an `overlay` flag whenever the user tapped back:

- Returning to `Inbox`, `Bots`, or `Spaces` inserted a sticky `Back to terminal` bar above the screen header, compressing the top visual hierarchy and diverging from all mobile design boards.
- Tapping the terminal header back button always jumped to `Inbox` even when the user entered from `Spaces` or from a `Bot` conversation, forcing a redundant `Back to Spaces` entry into the terminal `...` overflow menu.
- Pressing Android hardware back on a root tab reopened the previously closed terminal instead of handing control back to the OS.
- Persisting `sigo.last-terminal-link` caused normal cold launches to reconnect to the previous terminal instead of landing on `Inbox` (phone) or the `Select a terminal` empty state (iPad), conflicting with `Handoff` ([0011](./0011-handoff-continue-watching.md)).
- Switching between Home and detail views used hidden containers (`display: "none"`) with no native Push/Pop animation or iOS left-edge swipe-back gesture, while relying on a single hidden terminal mount to keep one unsent draft alive.

## Decision

### 1. Root Tabs -> Push detail stack and removal of `Back to terminal`

- Phone (narrow) layout uses `Inbox`, `Bots`, and `Spaces` as the root level and pushes detail screens onto a unified navigation stack supporting depths `[]`, `[bot]`, `[terminal]`, and `[bot, terminal]`.
- Remove the sticky `Back to terminal` bar on Home tabs completely. Cross-device continuation from a desktop computer belongs exclusively to the `Handoff` card at the top of `Inbox` ([0011](./0011-handoff-continue-watching.md)).
- Popping a detail screen unmounts it immediately and stops its live observing stream, returning to the exact originating screen (`Spaces -> Terminal -> Spaces`, `Bots -> Bot -> Terminal -> Bot -> Bots`, `Inbox` / Queue / Bot decision card / terminal deep link -> `Terminal -> Inbox`).
- Foreground terminal deep links and Bot push notifications reset the detail stack to the incoming target (with `Inbox` or `Bots` as the pop root respectively) rather than stacking unbounded history.
- Remove the redundant `Back to Spaces` item from the terminal `...` overflow menu. Retain explicit jump actions where they carry distinct intent: Chat `RequestCard` `N more` jumps directly to `Inbox`, and the terminal unavailable / remote identity-mismatch banner keeps its explicit `Back to Spaces` recovery action. The accessible screen-text reader modal (`readingText`) is unaffected.

### 2. Native Push/Pop transitions, iOS left-edge swipe-back, and iPad split continuity

- ~~Narrow layouts render the root Home screen and pushed detail screens inside `react-native-screens` (`ScreenStack` + `ScreenStackItem`) with `headerConfig={{ hidden: true }}` so Sigo's custom headers render inside standard native Push/Pop transitions.~~ Superseded by [0126](./0126-mobile-native-pinned-navigation-bars.md) (2026-12-11): stack items keep `ScreenStack` + `ScreenStackItem` but show the pinned native header instead of a hidden one.
- Detail stack items enable iOS interactive left-edge swipe-back (`gestureEnabled={true}`) while explicitly setting `fullScreenSwipeEnabled={false}`. On iOS 26+, `react-native-screens` defaults `fullScreenSwipeEnabled` to `true` when unset, which would steal horizontal panning inside wide-screen terminals; keeping swipe-back scoped to the left screen edge lets `UIScreenEdgePanGestureRecognizer` handle edge pops while horizontal `ScrollView` panning in the terminal viewport handles content drags cleanly.
- Native `onDismissed` syncs back into the navigation stack idempotently by monotonic per-push entry key (`dismissMobileDetail`): half-swipe cancels leave the detail screen mounted and its live stream uninterrupted; completed swipes commit Pop and unmount the screen; JS back buttons, Android hardware back, and late native dismiss events from a previously popped push of the same terminal or Bot never double-pop or dismiss a newly pushed screen.
- Android hardware back follows `pairing > pop detail stack > system exit on root tabs`, while keeping later-mounted overlays (Settings, Space detail, screen-text reader modal) ahead in LIFO priority.
- iPad two-column split layout (`>= 960pt`) keeps sidebar and detail side-by-side in `SplitShell` without `ScreenStack`, with no push animation and no detail back button. Breakpoint changes between narrow and split share the same navigation state and in-memory draft store so active terminal/Bot selection and drafts survive resize.

### 3. Clean cold start (remove `sigo.last-terminal-link`)

- Remove `lastTerminalStore` (`sigo.last-terminal-link`) from mobile preferences, startup launch resolution, and Environment/Service erasure paths, and clean up legacy keys during preference migration without failing startup.
- On a normal cold start (no incoming deep link and not launched from a notification), phone always lands on `Inbox` and iPad lands on the `Select a terminal` empty state.

### 4. Per-terminal and per-Bot in-memory drafts

- Store unsent drafts in process memory indexed by `(serviceOrigin, environmentId, coreId, address)` with separate slots for `terminal` view and `chat` view, and by `(serviceOrigin, environmentId, botId)` for Bot conversations. Never write unsent drafts to SQLite or SecureStore, and ignore writes without a valid Service origin so drafts cannot escape scope cleanup.
- Drafts survive popping/unmounting a detail screen, switching to other terminals or Bots, switching between Terminal and Chat view, and resizing between narrow and iPad split layouts.
- Drafts clear on confirmed send, Bot deletion, cold app restart, Service sign-out (clearing all drafts under that Service origin), or Environment access revocation / lease abort (clearing all drafts under that Environment).

## Rationale

- Matching native iOS and Android tab-plus-push conventions removes header clutter, restores predictable back navigation across `Inbox`, `Bots`, and `Spaces`, and delivers native transitions and single-handed left-edge swipe-back without introducing new native dependencies.
- Unmounting popped terminals immediately stops background streaming overhead instead of holding a hidden live view solely to preserve one draft, while an explicit in-memory draft store supports multiple terminals and both views cleanly and fails closed on sign-out or revocation.
- Landing cold starts on `Inbox` (or iPad empty state) aligns startup with the `Inbox`-first triage model and prevents stale terminal reconnects on launch.

## Superseded old decisions

None. Partly superseded itself by [0126](./0126-mobile-native-pinned-navigation-bars.md) (§2 hidden header). Complements [0011](./0011-handoff-continue-watching.md), [0015](./0015-mobile-terminal-input-bar.md), [0016](./0016-draft-kept-after-other-input.md), [0018](./0018-platform-visual-style.md), [0053](./0053-mobile-bots.md), and [0110](./0110-ios-boundary-states-closure.md).

## Corresponding check rules

- Mobile unit and shell tests (`mobile-navigation.test.ts`, `mobile-launch.test.ts`, `mobile-back.test.tsx`, `terminal-drafts.test.ts`, `terminal-chat.test.tsx`, `terminal-tools.test.ts`, `bot-screens.test.tsx`, `sigo.test.tsx`, `access-scopes.test.ts`) must verify clean cold start to `Inbox`, stack Push/Pop and per-push `onDismissed` idempotency, originating back labels (including `Back to Inbox` vs `Back to Bots` on `BotChatScreen`), Android hardware back priority, narrow <-> iPad split continuity, and scoped in-memory draft retention and revocation cleanup.
- `pnpm check` and `pnpm design:check` must pass.
- Manual or device verification against an isolated `herdr-core` must check clean `Inbox` header layout (no `Back to terminal` bar), native Push/Pop transitions, stream teardown on pop, draft restoration on re-entry, iOS left-edge swipe-back (cancel and commit) coexisting with wide-terminal horizontal panning on a touch-capable iOS device or simulator, and Android hardware back behavior on an attached Android device or emulator.
