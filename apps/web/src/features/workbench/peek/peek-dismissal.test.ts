import { expect, test } from "vitest";

import { getPeekPointerDismissal } from "./peek-dismissal.ts";

test("dismisses on the workbench background and restores focus", () => {
  expect(getPeekPointerDismissal(document.createElement("div"), null, [])).toBe(
    "close-and-restore-focus",
  );
});

test("leaves a click inside the sheet or an exempt portaled menu alone", () => {
  const sheet = document.createElement("section");
  const content = sheet.appendChild(document.createElement("span"));
  const menu = document.createElement("div");
  menu.dataset.slot = "peek-menu";
  const menuItem = menu.appendChild(document.createElement("button"));

  expect(getPeekPointerDismissal(content, sheet, [])).toBe("keep-open");
  expect(getPeekPointerDismissal(menuItem, sheet, ['[data-slot="peek-menu"]'])).toBe("keep-open");
});

test("dismisses without restoring focus when clicking an external pane or control", () => {
  const pane = document.createElement("section");
  pane.dataset.layoutPane = "other-pane";
  const terminal = pane.appendChild(document.createElement("span"));

  expect(getPeekPointerDismissal(terminal, null, [])).toBe("close");
  expect(getPeekPointerDismissal(document.createElement("button"), null, [])).toBe("close");
});

test("keeps Peek open when clicking inside the Scratch sheet, its menu item, or the Create trigger", () => {
  const scratchSheet = document.createElement("section");
  scratchSheet.dataset.scratchSheet = "";
  const scratchInner = scratchSheet.appendChild(document.createElement("div"));
  const toggleButton = document.createElement("button");
  toggleButton.dataset.scratchToggle = "";

  expect(getPeekPointerDismissal(scratchInner, null, [])).toBe("keep-open");
  expect(getPeekPointerDismissal(toggleButton, null, [])).toBe("keep-open");
  const create = document.createElement("button");
  create.dataset.tabCreateTrigger = "";
  expect(getPeekPointerDismissal(create, null, [])).toBe("keep-open");
});
