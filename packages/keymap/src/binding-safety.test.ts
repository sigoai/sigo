import { expect, test } from "vitest";

import {
  reservedByHost,
  resolveShortcutBindings,
  type ShortcutBindingEnvironment,
  type ShortcutOverride,
  type ShortcutPress,
} from "./index.ts";

const macDesktop: ShortcutBindingEnvironment = {
  host: "desktop",
  platform: "macos",
};

function makePress(
  partial: Partial<ShortcutPress> & Pick<ShortcutPress, "key" | "code">,
): ShortcutPress {
  return {
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    metaKey: false,
    ...partial,
  };
}

test("macOS desktop reserves every NSH platform-reserved shortcut (Cmd+Q, Cmd+H, Opt+Cmd+H, Cmd+M, Ctrl+Cmd+F)", () => {
  const reserved: ReadonlyArray<readonly [string, ShortcutPress, ShortcutOverride]> = [
    [
      "Cmd+Q",
      makePress({ key: "q", code: "KeyQ", metaKey: true }),
      {
        action: "toggle-sidebar",
        scope: "workbench",
        kind: "bind",
        trigger: { kind: "character", key: "q", modifiers: ["Meta"] },
      },
    ],
    [
      "Cmd+H",
      makePress({ key: "h", code: "KeyH", metaKey: true }),
      {
        action: "toggle-sidebar",
        scope: "workbench",
        kind: "bind",
        trigger: { kind: "character", key: "h", modifiers: ["Meta"] },
      },
    ],
    [
      "Opt+Cmd+H",
      makePress({ key: "h", code: "KeyH", altKey: true, metaKey: true }),
      {
        action: "toggle-sidebar",
        scope: "workbench",
        kind: "bind",
        trigger: { kind: "character", key: "h", modifiers: ["Alt", "Meta"] },
      },
    ],
    [
      "Cmd+M",
      makePress({ key: "m", code: "KeyM", metaKey: true }),
      {
        action: "toggle-sidebar",
        scope: "workbench",
        kind: "bind",
        trigger: { kind: "character", key: "m", modifiers: ["Meta"] },
      },
    ],
    [
      "Ctrl+Cmd+F",
      makePress({ key: "f", code: "KeyF", ctrlKey: true, metaKey: true }),
      {
        action: "toggle-sidebar",
        scope: "workbench",
        kind: "bind",
        trigger: { kind: "character", key: "f", modifiers: ["Control", "Meta"] },
      },
    ],
  ];

  for (const [label, press, override] of reserved) {
    expect(reservedByHost(press, macDesktop), `${label} must be host-reserved`).toBe(true);
    const resolved = resolveShortcutBindings(macDesktop, ["toggle-sidebar"], [override]);
    expect(resolved.issues.get("toggle-sidebar")?.reason, `${label} must reject binding`).toBe(
      "host-reserved",
    );
    expect(resolved.bindings).toEqual([]);
  }
});

test("macOS desktop keeps non-reserved neighbors bindable (Cmd+F, Shift+Cmd+M, Shift+Ctrl+Cmd+F, Opt+Cmd+M)", () => {
  const allowed: ReadonlyArray<readonly [string, ShortcutPress, ShortcutOverride]> = [
    [
      "Cmd+F",
      makePress({ key: "f", code: "KeyF", metaKey: true }),
      {
        action: "toggle-sidebar",
        scope: "workbench",
        kind: "bind",
        trigger: { kind: "character", key: "f", modifiers: ["Meta"] },
      },
    ],
    [
      "Shift+Cmd+M",
      makePress({ key: "M", code: "KeyM", shiftKey: true, metaKey: true }),
      {
        action: "toggle-sidebar",
        scope: "workbench",
        kind: "bind",
        trigger: { kind: "character", key: "m", modifiers: ["Shift", "Meta"] },
      },
    ],
    [
      "Opt+Cmd+M",
      makePress({ key: "m", code: "KeyM", altKey: true, metaKey: true }),
      {
        action: "toggle-sidebar",
        scope: "workbench",
        kind: "bind",
        trigger: { kind: "character", key: "m", modifiers: ["Alt", "Meta"] },
      },
    ],
    [
      "Shift+Ctrl+Cmd+F",
      makePress({ key: "F", code: "KeyF", ctrlKey: true, shiftKey: true, metaKey: true }),
      {
        action: "toggle-sidebar",
        scope: "workbench",
        kind: "bind",
        trigger: { kind: "character", key: "f", modifiers: ["Control", "Shift", "Meta"] },
      },
    ],
  ];

  for (const [label, press, override] of allowed) {
    expect(reservedByHost(press, macDesktop), `${label} must remain bindable`).toBe(false);
    const resolved = resolveShortcutBindings(macDesktop, ["toggle-sidebar"], [override]);
    expect(resolved.issues.size, `${label} must resolve cleanly`).toBe(0);
    expect(resolved.bindings).toHaveLength(1);
  }
});

test("physical overrides for Cmd+M and Ctrl+Cmd+F are also rejected as host-reserved on macOS desktop", () => {
  const resolvedM = resolveShortcutBindings(
    macDesktop,
    ["toggle-sidebar"],
    [
      {
        action: "toggle-sidebar",
        scope: "workbench",
        kind: "bind",
        trigger: { kind: "physical", code: "KeyM", modifiers: ["Meta"] },
      },
    ],
  );
  expect(resolvedM.issues.get("toggle-sidebar")?.reason).toBe("host-reserved");

  const resolvedF = resolveShortcutBindings(
    macDesktop,
    ["toggle-sidebar"],
    [
      {
        action: "toggle-sidebar",
        scope: "workbench",
        kind: "bind",
        trigger: { kind: "physical", code: "KeyF", modifiers: ["Control", "Meta"] },
      },
    ],
  );
  expect(resolvedF.issues.get("toggle-sidebar")?.reason).toBe("host-reserved");
});
