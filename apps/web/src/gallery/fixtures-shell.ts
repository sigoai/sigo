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
