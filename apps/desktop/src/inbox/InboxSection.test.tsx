import { expect, open, test } from "nsh/test";

import { BRAILLE_FRAMES } from "../ui/index.ts";
import { INBOX_GROUP_ORDER, sortInboxGroups } from "./inbox-model.ts";

test("sortInboxGroups enforces canonical Pinned -> Needs you -> Done -> In progress -> Idle -> Snoozed order", () => {
  const sorted = sortInboxGroups([
    { label: "Snoozed", count: 1, collapsed: true },
    { label: "Idle", count: 1, collapsed: false },
    { label: "In progress", count: 2, collapsed: false },
    { label: "Done", count: 1, collapsed: false },
    { label: "Needs you", count: 2, collapsed: false },
    { label: "Pinned", count: 1, collapsed: false },
  ]);
  expect(sorted.map((g) => g.label)).toEqual([...INBOX_GROUP_ORDER]);
});

test("InboxPanel handles canonical groups, helper nesting, 3FPS spinner + Reduce Motion, Next across collapsed groups, native row menu, and no whole-tree rebuild", async () => {
  const app = await open("./InboxSection.fixture.tsx", { platform: "macos" });

  // Snoozed and Needs you start collapsed in this fixture.
  expect(app.shows("Pinned release checklist")).toBe(true);
  expect(app.shows("Approve migration plan")).toBe(false);
  expect(app.shows("Later reminder")).toBe(false);

  // Nested helper row with elbow guide under parent terminal.
  expect(app.shows("Review MR 769")).toBe(true);
  expect(app.shows("Run e2e regression")).toBe(true);
  expect(app.shows("id:inbox-helper-elbow-t-helper")).toBe(true);

  // In progress renders shared-clock Braille spinner glyph (advances on tick).
  expect(app.shows(BRAILLE_FRAMES[0])).toBe(true);
  await app.press("id:btn-step-braille");
  expect(app.shows(BRAILLE_FRAMES[1])).toBe(true);

  // Under Reduce Motion, Braille spinner falls back to solid dot (no Braille glyph shown).
  await app.press("id:btn-toggle-rm");
  expect(app.shows(BRAILLE_FRAMES[1])).toBe(false);
  expect(app.shows("id:inbox-state-t-work")).toBe(true);
  await app.press("id:btn-toggle-rm");

  // Idle row has no status dot.
  expect(app.shows("Check GitHub Runner")).toBe(true);
  expect(app.shows("id:inbox-state-t-idle")).toBe(false);

  // Clicking Next auto-expands the collapsed Needs you group and jumps without whole-tree rebuild.
  const baselineMounts = app.workCounts().mountItems;
  const beforeNext = app.workCounts();
  await app.press("id:inbox-next-button");
  await app.waitFor("Action: next:t-needs");
  expect(app.shows("Approve migration plan")).toBe(true);
  expect(app.shows("Build failed on CI")).toBe(true);
  expect(app.shows("id:inbox-muted-t-err")).toBe(true);
  const afterNext = app.workCounts();
  expect(afterNext.mountItems - beforeNext.mountItems).toBeLessThan(baselineMounts / 2);

  // Right-click opens native row menu with pin / read / snooze / mute actions.
  await app.rightClick("id:inbox-entry-t-needs");
  await app.press("id:btn-read-menu");
  expect(
    app.shows("text:menu:inbox-row-t-needs:[inbox-pin,inbox-read,inbox-snooze,inbox-mute]"),
  ).toBe(true);
  await app.press("id:btn-pick-snooze");
  await app.waitFor("Action: mark:t-needs:snooze");

  // Updating a single entry state does not rebuild the whole Inbox tree.
  const beforeUpdate = app.workCounts();
  await app.press("id:btn-update-entry");
  const afterUpdate = app.workCounts();
  expect(afterUpdate.mountItems - beforeUpdate.mountItems).toBeLessThan(baselineMounts / 2);

  // Collapsing Inbox reveals the red Needs you count badge.
  await app.press("id:inbox-toggle-button");
  await app.waitFor("id:inbox-needs-you-badge");
  expect(app.shows("Pinned release checklist")).toBe(false);
});
