// Static fixtures for Component Gallery (SIGO-136): no core or network calls; snapshots rely solely on literals.
// Time-dependent components read GALLERY_NOW; Playwright pins the page clock to the same instant.

/** Fixed "now" for Gallery pages: 2026-11-20 09:30 UTC. */
export const GALLERY_NOW = new Date("2026-11-20T09:30:00Z");

export const galleryDate = (day: number) => new Date(2026, 10, day);

export const GALLERY_TERMINALS = [
  { id: "t1", name: "claude · sigo", space: "Sigo", status: "attention", updated: "2 min ago" },
  { id: "t2", name: "codex · relay", space: "Relay", status: "active", updated: "just now" },
  { id: "t3", name: "zsh · herdr", space: "Herdr", status: "done", updated: "1 hr ago" },
  { id: "t4", name: "opencode · docs", space: "Docs", status: "idle", updated: "Yesterday" },
] as const;

export type GalleryTerminal = (typeof GALLERY_TERMINALS)[number];

export const GALLERY_SPACES = ["Sigo", "Relay", "Herdr", "Docs"] as const;

export const GALLERY_DEVICES = [
  { id: "d1", name: "MacBook Pro", kind: "Computer", lastSeen: "Online" },
  { id: "d2", name: "iPhone", kind: "Phone", lastSeen: "3 min ago" },
  { id: "d3", name: "iPad", kind: "Tablet", lastSeen: "Yesterday" },
] as const;

/** 1×1 transparent PNG so AvatarImage triggers no network request. */
export const GALLERY_AVATAR_SRC =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

/** Default chat entries from the ChatThread board script. */
export const GALLERY_CHAT_ENTRIES = [
  { kind: "separator", id: "sep", label: "New conversation", time: "10:12" },
  {
    kind: "user",
    id: "u1",
    text: "Wrap up SIGO-13: merge the remaining sub-tickets, run check, then tick acceptance in the issue tracker.",
  },
  {
    kind: "agent",
    id: "a1",
    spans: [
      "SIGO-22 merged into the integration branch ",
      { code: "5a993123" },
      ". Standards and Spec reviews are running in parallel.",
    ],
  },
  {
    kind: "tools",
    id: "tools",
    tools: [
      {
        id: "check",
        kind: "command",
        label: "pnpm check",
        // oxlint-disable-next-line sigo/no-emoji-icon -- Fixture simulates agent tool output text, not a UI icon.
        summary: "lint ✓ · types ✓ · boundaries ✓ · 412 passed",
        done: true,
      },
      { id: "read", kind: "file", label: "Read", summary: "docs/agents/acceptance.md · 128 lines" },
      { id: "think", kind: "thinking", label: "Thinking · 12 s" },
    ],
  },
  {
    kind: "checklist",
    id: "tickets",
    title: "All four sub-tickets are done:",
    items: [
      { id: "SIGO-19", label: "mobile forms" },
      { id: "SIGO-20", label: "mobile overlays" },
      { id: "SIGO-21", label: "mobile display" },
      { id: "SIGO-22", label: "completeness" },
    ],
  },
  {
    kind: "agent",
    id: "a2",
    spans: [
      "Ready to tick SIGO-13 acceptance in the issue tracker. Android verified only up to the pairing page; observing, take control and input not yet tested on a real device.",
    ],
  },
] as const;

/** Request card fixture (RequestCard board): waited 4 min, 1 more needs you. */
export const GALLERY_REQUEST = {
  waitedSince: GALLERY_NOW.getTime() - 4 * 60_000,
  now: GALLERY_NOW.getTime(),
  question: 'Mark them as "unverified items" and advance to done?',
  others: 1,
} as const;

export const GALLERY_REQUEST_OPTIONS = [
  { key: "1", text: "Mark as unverified, advance to done" },
  { key: "2", text: "Wait for me to finish testing on Android" },
  { key: "3", text: "Other reply…" },
] as const;
