// Static fixtures for Component Gallery (SIGO-136): no core or network calls; snapshots rely solely on literals.
// Time-dependent components read GALLERY_NOW; Playwright pins the page clock to the same instant.
// Split by surface: shell data, chat entries, and chat tool transcript fixtures.

export * from "./fixtures-shell.ts";
export * from "./fixtures-chat.ts";
export * from "./fixtures-chat-turns.ts";
export * from "./fixtures-chat-tools.ts";
