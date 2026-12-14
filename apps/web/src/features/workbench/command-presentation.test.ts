import {
  DESKTOP_DEFAULTS,
  isShortcutId,
  keyboardPreferencesSchema,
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
    ["toggle-sidebar", "toggle-right-panel"],
    overrides,
    undefined,
    new Set(["toggle-sidebar", "toggle-right-panel", "command-palette"]),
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

  test("toggle-right-panel presents contextual titles, platform defaults, and disabled state on none surfaces", () => {
    const filesClosed = present(
      MAC,
      true,
      [],
      context({
        "toggle-right-panel": handler({ rightPanel: { surface: "files", open: false } }),
      }),
    ).find(({ id }) => id === "toggle-right-panel");
    expect(filesClosed).toMatchObject({
      label: "Show files",
      bindings: ["⌥⌘B"],
      unavailable: undefined,
    });

    const filesOpen = present(
      LINUX,
      true,
      [],
      context(
        { "toggle-right-panel": handler({ rightPanel: { surface: "files", open: true } }) },
        { platform: "linux" },
      ),
    ).find(({ id }) => id === "toggle-right-panel");
    expect(filesOpen).toMatchObject({
      label: "Hide files",
      bindings: ["Ctrl+Alt+B"],
      unavailable: undefined,
    });

    const botClosed = present(
      MAC,
      false,
      [],
      context({
        "toggle-right-panel": handler({ rightPanel: { surface: "bot-home", open: false } }),
      }),
    ).find(({ id }) => id === "toggle-right-panel");
    expect(botClosed).toMatchObject({
      label: "Show Bot home",
      bindings: ["⌥⌘B"],
      unavailable: undefined,
    });

    const botOpen = present(
      LINUX,
      false,
      [],
      context(
        { "toggle-right-panel": handler({ rightPanel: { surface: "bot-home", open: true } }) },
        { platform: "linux" },
      ),
    ).find(({ id }) => id === "toggle-right-panel");
    expect(botOpen).toMatchObject({
      label: "Hide Bot home",
      bindings: ["Ctrl+Alt+B"],
      unavailable: undefined,
    });

    const noneSurface = present(
      MAC,
      true,
      [],
      context({
        "toggle-right-panel": handler({
          available: false,
          unavailableReason: "Requires a view with a right panel",
          rightPanel: { surface: "none", open: false },
        }),
      }),
    ).find(({ id }) => id === "toggle-right-panel");
    expect(noneSurface).toMatchObject({
      label: "Toggle right panel",
      unavailable: "Requires a view with a right panel",
    });
  });

  test("toggle-files targets the active Space and reports unavailable outside Space views", () => {
    const rows = present(
      MAC,
      true,
      [],
      context({
        "toggle-files": handler({
          available: false,
          unavailableReason: "Requires an active Space",
        }),
      }),
    );
    expect(rows.find(({ id }) => id === "toggle-files")).toMatchObject({
      label: "Files",
      target: "Current Space",
      condition: "Requires an active Space",
      unavailable: "Requires an active Space",
    });
  });
});

describe("Command ids stay compatible with stored bindings", () => {
  test("every bound id is a Command with the same id", () => {
    for (const id of Object.keys(DESKTOP_DEFAULTS)) {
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

  test("stored preferences with custom and disabled bindings keep applying to their Commands", () => {
    // Keyboard preferences version 3 exactly as stored before SIGO-737 removed keymap action presentation.
    const stored = keyboardPreferencesSchema.parse(
      JSON.parse(
        JSON.stringify({
          version: 3,
          host: "desktop",
          platform: "macos",
          autoCopy: false,
          bindings: [
            {
              action: "toggle-sidebar",
              scope: "workbench",
              kind: "bind",
              trigger: { kind: "character", key: "j", modifiers: ["Meta", "Shift"] },
            },
            { action: "split-right", scope: "workbench", kind: "disabled" },
            { action: "toggle-files", scope: "workbench", kind: "unbound" },
          ],
        }),
      ),
    );
    const rows = present(
      MAC,
      true,
      stored.bindings,
      context({ "toggle-sidebar": handler(), "split-right": handler(), "toggle-files": handler() }),
    );
    expect(rows.find(({ id }) => id === "toggle-sidebar")).toMatchObject({
      label: "Collapse sidebar",
      bindings: ["⇧⌘J"],
    });
    expect(rows.find(({ id }) => id === "split-right")).toMatchObject({
      label: "Split right",
      bindings: [],
      bindingStatus: "Disabled · Unbound",
    });
    expect(rows.find(({ id }) => id === "toggle-files")).toMatchObject({
      label: "Files",
      bindings: [],
      bindingStatus: "Unbound",
    });
  });
});

describe("Command copy lives in the registry (SIGO-737)", () => {
  test("titles, targets, and conditions of shortcut-backed Commands", () => {
    expect(WORKBENCH_COMMANDS.get("new-tab")).toMatchObject({
      title: "New tab",
      target: "Current Space",
      condition: "Requires an available Space",
    });
    expect(WORKBENCH_COMMANDS.get("toggle-scratch")).toMatchObject({
      title: "Toggle Scratch",
      target: "Current workbench",
      condition: "Requires an open workbench",
    });
    expect(WORKBENCH_COMMANDS.get("close-pane")?.title).toBe("Close pane (keep running)");
    expect(WORKBENCH_COMMANDS.get("close-tab")?.title).toBe("Close tab (keep running)");
    expect(WORKBENCH_COMMANDS.get("end-terminal")?.title).toBe("End terminal");
    expect(WORKBENCH_COMMANDS.get("redraw-terminal")?.title).toBe("Redraw terminal");
  });

  test("every Command row has English title, scope, target, and condition", () => {
    for (const row of present(MAC, true, [], context({}))) {
      for (const text of [row.label, row.scope, row.target, row.condition]) {
        expect(text.length).toBeGreaterThan(0);
        expect(text).not.toMatch(/\p{Script=Han}/u);
      }
    }
  });
});
