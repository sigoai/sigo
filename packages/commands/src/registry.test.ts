import { describe, expect, it } from "vitest";

import type { Command, ExecutionContext } from "./command.ts";
import { createCommandRegistry, runCommand } from "./registry.ts";

interface TestContext extends ExecutionContext {
  readonly sidebar: { enabled: boolean; toggles: number };
}

const noKeys = { macos: [], windows: [], linux: [] } as const;

function toggleSidebar(): Command<TestContext> {
  return {
    id: "toggle-sidebar",
    title: "Collapse sidebar",
    subject: undefined,
    defaultBindings: { macos: ["Meta+b"], windows: ["Ctrl+Shift+b"], linux: ["Ctrl+Shift+b"] },
    availability: (context) =>
      context.sidebar.enabled ? { available: true } : { available: false, reason: "No sidebar" },
    run: (context) => {
      context.sidebar.toggles += 1;
    },
  };
}

function context(enabled: boolean): TestContext {
  return { platform: "macos", sidebar: { enabled, toggles: 0 } };
}

describe("createCommandRegistry", () => {
  it("looks Commands up by id and keeps declaration order", () => {
    const registry = createCommandRegistry<TestContext>([
      toggleSidebar(),
      {
        id: "settings",
        title: "Settings",
        subject: undefined,
        defaultBindings: noKeys,
        availability: () => ({ available: true }),
        run: () => undefined,
      },
    ]);
    expect(registry.get("toggle-sidebar")?.title).toBe("Collapse sidebar");
    expect(registry.get("missing")).toBeUndefined();
    expect(registry.commands.map(({ id }) => id)).toEqual(["toggle-sidebar", "settings"]);
  });

  it("rejects duplicate Command ids so one id never means two actions", () => {
    expect(() => createCommandRegistry([toggleSidebar(), toggleSidebar()])).toThrow(
      /Duplicate Command id "toggle-sidebar"/,
    );
  });

  it("cannot be changed after assembly", () => {
    const registry = createCommandRegistry<TestContext>([toggleSidebar()]);
    expect(Object.isFrozen(registry)).toBe(true);
    expect(Object.isFrozen(registry.commands)).toBe(true);
  });

  it("lists the Commands that act on an item kind", () => {
    const rename: Command<TestContext, "space"> = {
      id: "rename-space",
      title: "Rename Space",
      subject: "space",
      defaultBindings: noKeys,
      availability: () => ({ available: true }),
      run: () => undefined,
    };
    const registry = createCommandRegistry<TestContext>([toggleSidebar(), rename]);
    expect(registry.forSubject("space").map(({ id }) => id)).toEqual(["rename-space"]);
    expect(registry.forSubject(undefined).map(({ id }) => id)).toEqual(["toggle-sidebar"]);
  });
});

describe("runCommand", () => {
  it("runs an available Command", () => {
    const registry = createCommandRegistry<TestContext>([toggleSidebar()]);
    const current = context(true);
    expect(runCommand(registry, "toggle-sidebar", current)).toEqual({ status: "executed" });
    expect(current.sidebar.toggles).toBe(1);
  });

  it("checks availability again at run time and reports the reason", () => {
    const registry = createCommandRegistry<TestContext>([toggleSidebar()]);
    const current = context(false);
    expect(runCommand(registry, "toggle-sidebar", current)).toEqual({
      status: "unavailable",
      reason: "No sidebar",
    });
    expect(current.sidebar.toggles).toBe(0);
  });

  it("treats a Command that declines at run time as unavailable", () => {
    const registry = createCommandRegistry<TestContext>([
      { ...toggleSidebar(), run: () => false as const },
    ]);
    expect(runCommand(registry, "toggle-sidebar", context(true))).toEqual({
      status: "unavailable",
      reason: "Collapse sidebar did not run",
    });
  });

  it("reports unknown Command ids instead of throwing", () => {
    const registry = createCommandRegistry<TestContext>([]);
    expect(runCommand(registry, "nope", context(true))).toEqual({ status: "unknown" });
  });

  it("passes the subject item to Commands that act on one", () => {
    const seen: string[] = [];
    const open: Command<TestContext, "space"> = {
      id: "open-space",
      title: "Open Space",
      subject: "space",
      defaultBindings: noKeys,
      availability: (_context, space) =>
        space.spaceId === "gone"
          ? { available: false, reason: "Space closed" }
          : { available: true },
      run: (_context, space) => {
        seen.push(space.spaceId);
      },
    };
    const registry = createCommandRegistry<TestContext>([open]);
    const space = { kind: "space", environmentId: "e", coreId: "c", spaceId: "s1" } as const;
    expect(runCommand(registry, "open-space", context(true), space)).toEqual({
      status: "executed",
    });
    expect(
      runCommand(registry, "open-space", context(true), { ...space, spaceId: "gone" }),
    ).toEqual({ status: "unavailable", reason: "Space closed" });
    expect(runCommand(registry, "open-space", context(true))).toEqual({
      status: "unavailable",
      reason: "Open Space needs a space",
    });
    expect(seen).toEqual(["s1"]);
  });
});
