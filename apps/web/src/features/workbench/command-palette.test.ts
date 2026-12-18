import { authorizeOwners, rankPaletteItems } from "@sigo/commands";
import { describe, expect, test, vi } from "vitest";

import { newSpaceTarget, newSpaceUnavailableReason } from "./command-palette.ts";
import type { PresentedAction } from "./command-presentation.ts";
import { commandPaletteItems } from "./palette-items.ts";
import { createShortcutConfiguration } from "./shortcut-configuration.ts";
import { WORKBENCH_COMMANDS } from "./workbench-commands.ts";

// Command palette helpers: Command items from the registry presentation and the New Space target.

const cores = [
  {
    coreId: "core-1",
    name: "main",
    terminals: [
      { terminalId: "t1", name: "zsh", title: "", state: "live" as const },
      { terminalId: "t2", name: "pnpm dev", title: "", state: "live" as const },
      { terminalId: "t3", name: "finished", title: "", state: "finished" as const },
    ],
  },
];

function action(
  id: PresentedAction["id"],
  overrides: Partial<PresentedAction> = {},
): PresentedAction {
  const command = WORKBENCH_COMMANDS.get(id);
  const label = command?.title ?? id;
  const target = command?.target ?? "";
  const condition = command?.condition ?? "";
  return {
    id,
    label,
    scope: "Workbench",
    target,
    condition,
    unavailable: undefined,
    bindings: [],
    mode: undefined,
    local: false,
    searchText: id,
    ...overrides,
  };
}

function search(query: string, actions: readonly PresentedAction[]) {
  return rankPaletteItems(commandPaletteItems(actions), {
    query,
    now: 0,
    isOwnerAuthorized: authorizeOwners({ environmentIds: [], workspaceIds: [] }),
  });
}

describe("Command items", () => {
  test("Toggle Scratch is found by scratch and shows its platform shortcut (SIGO-605)", () => {
    const ua = vi.spyOn(navigator, "userAgent", "get");
    try {
      ua.mockReturnValue("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)");
      const macBindings = createShortcutConfiguration(false, ["toggle-scratch"], []).labels(
        "toggle-scratch",
      );
      expect(macBindings).toEqual(["⌘J"]);
      ua.mockReturnValue("Mozilla/5.0 (X11; Linux x86_64)");
      expect(
        createShortcutConfiguration(false, ["toggle-scratch"], []).labels("toggle-scratch"),
      ).toEqual(["Ctrl+`"]);

      const results = search("scratch", [
        action("toggle-scratch", { bindings: macBindings }),
        action("new-tab"),
      ]);
      expect(results.map(({ item }) => item.title)).toEqual(["Toggle Scratch"]);
      expect(results[0]?.kind).toBe("Command");
      expect(results[0]?.item.accessories?.shortcut).toEqual(["⌘J"]);
    } finally {
      ua.mockRestore();
    }
  });

  test("an unavailable Command stays listed, disabled with its reason", () => {
    const [result] = search("new space", [
      action("new-space", { unavailable: "Computer offline" }),
    ]);
    expect(result?.item.subtitle).toBe("Unavailable · Computer offline");
    expect(result?.item.accessories?.unavailable).toBe("Computer offline");
  });
});

describe("New Space unavailable reason", () => {
  test("names an offline target computer", () => {
    const local = { local: true, status: "offline" as const };
    const remote = { local: false, status: "online" as const };
    expect(newSpaceUnavailableReason([local, remote], false)).toBe("Computer offline");
    expect(newSpaceUnavailableReason([remote], true)).toBe("No available core");
  });
});

describe("新建 Space 落点（SIGO-97 B7/B8）", () => {
  const directoryOf = (environmentId: string) => ({ environmentId, name: environmentId, cores });
  const local = { local: true, status: "online" as const, directory: directoryOf("env-local") };
  const remote = { local: false, status: "online" as const, directory: directoryOf("env-vps") };
  const offline = { local: false, status: "offline" as const, directory: undefined };

  test("全部电脑时落本机，用它的第一个 core", () => {
    expect(newSpaceTarget([remote, local], false)).toMatchObject({
      directory: { environmentId: "env-local" },
      coreId: "core-1",
    });
  });

  test("筛选到一台时落那台，用它的第一个 core", () => {
    expect(newSpaceTarget([remote], true)).toMatchObject({
      directory: { environmentId: "env-vps" },
      coreId: "core-1",
    });
  });

  test("焦点终端在第二个 core：⌘K 落那个 core（SIGO-197 review H2）", () => {
    const twoCores = {
      local: false,
      status: "online" as const,
      directory: {
        environmentId: "env-vps",
        name: "vps",
        cores: [...cores, { ...cores[0]!, coreId: "core-2", name: "second" }],
      },
    };
    expect(
      newSpaceTarget([twoCores], true, { environmentId: "env-vps", coreId: "core-2" }),
    ).toMatchObject({ coreId: "core-2" });
    // Focused terminal belongs to another computer: still fall back to this computer's first core.
    expect(
      newSpaceTarget([twoCores], true, { environmentId: "env-local", coreId: "core-2" }),
    ).toMatchObject({ coreId: "core-1" });
  });

  test("没有焦点终端时用选中 Space 的 core，再退回第一个 core（SIGO-195 review A2）", () => {
    const twoCores = {
      local: false,
      status: "online" as const,
      directory: {
        environmentId: "env-vps",
        name: "vps",
        cores: [...cores, { ...cores[0]!, coreId: "core-2", name: "second" }],
      },
    };
    expect(
      newSpaceTarget([twoCores], true, undefined, {
        environmentId: "env-vps",
        coreId: "core-2",
      }),
    ).toMatchObject({ coreId: "core-2" });
    // Focused terminal takes precedence over the selected Space.
    expect(
      newSpaceTarget(
        [twoCores],
        true,
        { environmentId: "env-vps", coreId: "core-1" },
        { environmentId: "env-vps", coreId: "core-2" },
      ),
    ).toMatchObject({ coreId: "core-1" });
  });

  test("落点没有目录或没有 core 时不能新建", () => {
    expect(newSpaceTarget([offline], true)).toBeUndefined();
    expect(newSpaceTarget([remote], false)).toBeUndefined();
    const empty = {
      local: true,
      status: "online" as const,
      directory: { ...directoryOf("x"), cores: [] },
    };
    expect(newSpaceTarget([empty], false)).toBeUndefined();
  });

  test("目录缓存仍在时，离线电脑和断线机器不能新建 Space", () => {
    const offlineComputer = { ...remote, status: "offline" as const };
    const disconnectedMachine = {
      ...remote,
      status: "online" as const,
      directory: {
        ...remote.directory,
        cores: [
          {
            ...cores[0]!,
            machine: {
              id: "box",
              name: "box",
              state: "disconnected",
              since: null,
              why: null,
              host: null,
              version: null,
            },
          },
        ],
      },
    };
    expect(newSpaceTarget([offlineComputer], true)).toBeUndefined();
    expect(newSpaceTarget([disconnectedMachine], true)).toBeUndefined();
  });
});
