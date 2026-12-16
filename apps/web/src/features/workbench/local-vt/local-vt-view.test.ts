import { afterEach, expect, test } from "vitest";

import { currentTerminalLook } from "../../settings/terminal-appearance.ts";
import { viewerColors } from "./local-vt-view.ts";

// Colors core answers OSC 10/11/12 with: what the pane draws, with the focused card surface (never the dimmed one) as background.

afterEach(() => {
  document.body.replaceChildren();
  document.documentElement.style.removeProperty("--surface-pane");
  document.documentElement.style.removeProperty("--surface-card");
});

function card(focused: boolean) {
  document.documentElement.style.setProperty("--surface-pane", "#1D1D23");
  const element = document.createElement("div");
  element.dataset.slot = "pane-card";
  element.style.setProperty("--pane-card-surface", focused ? "#1D1D23" : "#15151A");
  const viewport = document.createElement("div");
  element.append(viewport);
  document.body.append(element);
  return viewport;
}

test("a pane card reports its focused surface whether or not it is focused, plus the scheme foreground and cursor", () => {
  const { theme } = currentTerminalLook();
  const scheme = {
    fg: Number.parseInt(theme.foreground?.slice(1) ?? "", 16),
    cursor: Number.parseInt(theme.cursor?.slice(1) ?? "", 16),
  };
  expect(viewerColors(card(true))).toEqual({ ...scheme, bg: 0x1d1d23 });
  expect(viewerColors(card(false))).toEqual({ ...scheme, bg: 0x1d1d23 });
});

test("outside a card the scheme background counts; Scratch uses surface-card; before a viewport mounts, surface-pane counts", () => {
  const { theme } = currentTerminalLook();
  const peek = document.createElement("div");
  document.body.append(peek);
  expect(viewerColors(peek).bg).toBe(Number.parseInt(theme.background?.slice(1) ?? "", 16));

  document.documentElement.style.setProperty("--surface-card", "#F9F9FA");
  document.documentElement.style.setProperty("--surface-pane", "#FFFFFF");
  const scratch = document.createElement("div");
  scratch.dataset.terminalSurface = "";
  scratch.style.setProperty("--pane-card-surface", "#F9F9FA");
  const scratchViewport = document.createElement("div");
  scratch.append(scratchViewport);
  document.body.append(scratch);
  expect(viewerColors(scratchViewport).bg).toBe(0xf9f9fa);
  expect(viewerColors(null).bg).toBe(0xffffff);
});
