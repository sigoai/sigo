import {
  isShortcutId,
  SHORTCUT_ACTIONS,
  shortcutOverrideSchema,
  type ShortcutOverride,
} from "@sigo/keymap";
import { afterEach, describe, expect, test, vi } from "vitest";

import { presentWorkbenchCommands } from "./command-presentation.ts";
import { createShortcutConfiguration } from "./shortcut-configuration.ts";
import {
  WORKBENCH_COMMANDS,
  type CommandHandlerState,
  type WorkbenchCommandContext,
} from "./workbench-commands.ts";

// Palette Commands group rows come from the Workbench Command registry (SIGO-735); shortcut hints come from effective bindings.

const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)";
const LINUX = "Mozilla/5.0 (X11; Linux x86_64)";

function handler(overrides: Partial<CommandHandlerState> = {}): CommandHandlerState {
  return { available: true, sidebarCollapsed: false, run: () => undefined, ...overrides };
}

function context(
  handlers: Partial<Record<string, CommandHandlerState>>,
  overrides: Partial<WorkbenchCommandContext> = {},
): WorkbenchCommandContext {
  return {
    platform: "macos",
    handler: (id) => handlers[id],
    localComputer: false,
    botsHidden: false,
    ...overrides,
  };
}

function present(
  userAgent: string,
  desktop: boolean,
  overrides: readonly ShortcutOverride[],
  current: WorkbenchCommandContext,
) {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(userAgent);
  // Desktop labels need a confirmed keyboard layout; unconfirmed layouts show "Keyboard layout unconfirmed".
  const configuration = createShortcutConfiguration(
    desktop,
    ["toggle-sidebar"],
    overrides,
    undefined,
    new Set(["toggle-sidebar", "command-palette"]),
  );
  return presentWorkbenchCommands(WORKBENCH_COMMANDS, current, {
    configuration,
    host: desktop,
    terminalExit: undefined,
  });
}

afterEach(() => vi.restoreAllMocks());

describe("Commands group from the registry", () => {
  test("lists registry Commands in registry order with their titles", () => {
    const rows = present(MAC, false, [], context({}));
    // Item Commands (subject kinds) belong to action panels, not to the Commands group.
    const visible = WORKBENCH_COMMANDS.forSubject(undefined).filter(
      (command) => command.visible?.(context({})) ?? true,
    );
    expect(rows.map(({ id }) => id)).toEqual(visible.map(({ id }) => id));
    expect(rows.find(({ id }) => id === "new-tab")?.label).toBe("New tab");
    expect(rows.some(({ id }) => id === "add-phone")).toBe(false);
    expect(present(MAC, false, [], context({}, { localComputer: true })).at(-1)?.id).toBe(
      "add-phone",
    );
  });

  test("shows the platform's effective default binding", () => {
    const current = context({ "toggle-sidebar": handler() });
    expect(present(MAC, true, [], current).find(({ id }) => id === "toggle-sidebar")).toMatchObject(
      { label: "Collapse sidebar", bindings: ["⌘B"], unavailable: undefined },
    );
    expect(
      present(
        LINUX,
        true,
        [],
        context({ "toggle-sidebar": handler() }, { platform: "linux" }),
      ).find(({ id }) => id === "toggle-sidebar")?.bindings,
    ).toEqual(["Ctrl+Shift+B"]);
  });

  test("shows a user's custom binding instead of the replaced default", () => {
    const custom: ShortcutOverride = {
      action: "toggle-sidebar",
      scope: "workbench",
      kind: "bind",
      trigger: { kind: "character", key: "j", modifiers: ["Meta", "Shift"] },
    };
    const row = present(MAC, true, [custom], context({ "toggle-sidebar": handler() })).find(
      ({ id }) => id === "toggle-sidebar",
    );
    expect(row?.bindings).toEqual(["⇧⌘J"]);
  });

  test("a disabled binding leaves the Command unbound", () => {
    const disabled: ShortcutOverride = {
      action: "toggle-sidebar",
      scope: "workbench",
      kind: "disabled",
    };
    const row = present(MAC, true, [disabled], context({ "toggle-sidebar": handler() })).find(
      ({ id }) => id === "toggle-sidebar",
    );
    expect(row).toMatchObject({ bindings: [], bindingStatus: "Disabled · Unbound" });
  });

  test("shows why a Command is unavailable", () => {
    const rows = present(
      MAC,
      true,
      [],
      context({ "toggle-sidebar": handler({ available: false, unavailableReason: "No sidebar" }) }),
    );
    expect(rows.find(({ id }) => id === "toggle-sidebar")?.unavailable).toBe("No sidebar");
    expect(rows.find(({ id }) => id === "new-tab")?.unavailable).toBe("No active Space");
    expect(rows.find(({ id }) => id === "command-palette")?.unavailable).toBe(
      "This computer's terminal directory is not available yet",
    );
  });

  test("labels follow current state", () => {
    const rows = present(
      MAC,
      true,
      [],
      context({ "toggle-sidebar": handler({ sidebarCollapsed: true }) }),
    );
    expect(rows.find(({ id }) => id === "toggle-sidebar")?.label).toBe("Expand sidebar");
  });
});

describe("Command ids stay compatible with stored bindings", () => {
  test("every shortcut action is a Command with the same id", () => {
    for (const id of Object.keys(SHORTCUT_ACTIONS)) {
      expect(isShortcutId(id)).toBe(true);
      expect(WORKBENCH_COMMANDS.get(id)?.id).toBe(id);
    }
  });

  test("a binding stored before the registry existed still applies to its Command", () => {
    // Stored shape from keyboard preferences version 3, keyed by the legacy ShortcutId.
    const stored = shortcutOverrideSchema.parse(
      JSON.parse(
        '{"action":"command-palette","scope":"workbench","kind":"bind","trigger":{"kind":"character","key":"k","modifiers":["Meta"]}}',
      ),
    );
    const row = present(MAC, true, [stored], context({ "command-palette": handler() })).find(
      ({ id }) => id === "command-palette",
    );
    expect(row?.bindings).toEqual(["⌘K"]);
  });
});
