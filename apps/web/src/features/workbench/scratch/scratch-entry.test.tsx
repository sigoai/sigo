import type { TerminalDirectory } from "@sigo/terminals/contract";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { RemoteCoreLostBanner } from "../connection-banners.tsx";
import { publishFocusedRoot } from "../focused-root.ts";
import { publishFocusedTerminal } from "../focused-terminal.ts";
import {
  createWorkbenchStores,
  WorkbenchStoresProvider,
  type WorkbenchStores,
} from "../workbench-stores.tsx";
import {
  findCurrentScratchTerminal,
  isPathWithinRoot,
  isScratchForegroundRunning,
} from "./scratch-entry-model.ts";
import { ScratchEntry } from "./scratch-entry.tsx";

let stores: WorkbenchStores;

function renderWithStores(ui: ReactNode) {
  const result = render(<WorkbenchStoresProvider stores={stores}>{ui}</WorkbenchStoresProvider>);
  return {
    ...result,
    rerender: (next: ReactNode) =>
      result.rerender(<WorkbenchStoresProvider stores={stores}>{next}</WorkbenchStoresProvider>),
  };
}

beforeEach(() => {
  stores = createWorkbenchStores();
});

afterEach(() => {
  cleanup();
  publishFocusedRoot(undefined);
  stores.dispose();
});

function makeDirectory(
  terminals: TerminalDirectory["cores"][number]["terminals"],
  coreId = "core-1",
): TerminalDirectory {
  return {
    environmentId: "env-1",
    name: "MacBook Pro",
    cores: [{ coreId, name: "local", terminals }],
  };
}

describe("Scratch running-dot derivation", () => {
  test("matches cwd inside root, rejects sibling prefix, and handles macOS /private symlinks", () => {
    expect(isPathWithinRoot("/repo/sigo", "/repo/sigo")).toBe(true);
    expect(isPathWithinRoot("/repo/sigo/apps/web", "/repo/sigo")).toBe(true);
    expect(isPathWithinRoot("/repo/sigo-other", "/repo/sigo")).toBe(false);
    expect(isPathWithinRoot("/tmp/work/sub", "/private/tmp/work")).toBe(true);
    expect(isPathWithinRoot("/private/var/folders/a/b", "/var/folders/a")).toBe(true);
    expect(isPathWithinRoot("/repo/sub", "/")).toBe(true);
  });

  test("picks deepest matching live Scratch root and detects non-shell foreground programs", () => {
    const directory = makeDirectory([
      {
        address: "t1",
        name: "main",
        title: "main",
        state: "live",
        cwd: "/repo/outer/inner/src",
        program: { key: "shell", name: "zsh", agent: false },
      },
      {
        address: "t2",
        name: null,
        title: "",
        state: "live",
        cwd: "/repo/outer",
        program: { key: "program", name: "sleep", agent: false },
        scratch: { root: "/repo/outer" },
      },
      {
        address: "t3",
        name: null,
        title: "",
        state: "live",
        cwd: "/repo/outer/inner",
        program: { key: "shell", name: "zsh", agent: false },
        scratch: { root: "/repo/outer/inner" },
      },
    ]);

    const innerMatch = findCurrentScratchTerminal({
      directory,
      focusedRoot: {
        kind: "terminal",
        environmentId: "env-1",
        coreId: "core-1",
        address: "t1",
        cwd: "/repo/outer/inner/src",
      },
    });
    expect(innerMatch?.address).toBe("t3");
    expect(isScratchForegroundRunning(innerMatch)).toBe(false);

    const outerMatch = findCurrentScratchTerminal({
      directory,
      focusedRoot: {
        kind: "terminal",
        environmentId: "env-1",
        coreId: "core-1",
        address: "t1",
        cwd: "/repo/outer/packages",
      },
    });
    expect(outerMatch?.address).toBe("t2");
    expect(isScratchForegroundRunning(outerMatch)).toBe(true);
  });

  test("detects child shells and shell scripts via server-derived scratch.foregroundBusy even when program.key is shell", () => {
    expect(
      isScratchForegroundRunning({
        address: "s1",
        name: null,
        title: "sh",
        state: "live",
        program: { key: "shell", name: "sh", agent: false },
        scratch: { root: "/repo/sigo", foregroundBusy: true },
      }),
    ).toBe(true);

    expect(
      isScratchForegroundRunning({
        address: "s1",
        name: null,
        title: "zsh",
        state: "live",
        program: { key: "shell", name: "zsh", agent: false },
        scratch: { root: "/repo/sigo", foregroundBusy: false },
      }),
    ).toBe(false);
  });

  test("matches File pane and empty-tab Space targets without a focused terminal", () => {
    const directory = makeDirectory([
      {
        address: "t-scratch",
        name: null,
        title: "",
        state: "live",
        program: { key: "shell", name: "bash", agent: false },
        scratch: { root: "/repo/sigo", foregroundBusy: true },
      },
    ]);

    const fileMatch = findCurrentScratchTerminal({
      directory,
      focusedRoot: {
        kind: "file",
        environmentId: "env-1",
        coreId: "core-1",
        path: "/repo/sigo/apps/web/src/main.tsx",
      },
    });
    expect(fileMatch?.address).toBe("t-scratch");

    const spaceMatch = findCurrentScratchTerminal({
      directory,
      focusedRoot: {
        kind: "space",
        environmentId: "env-1",
        coreId: "core-1",
        spaceId: "sp-1",
        folder: "/repo/sigo/packages",
      },
    });
    expect(spaceMatch?.address).toBe("t-scratch");

    const spaceViaKnownRoot = findCurrentScratchTerminal({
      directory,
      focusedRoot: {
        kind: "space",
        environmentId: "env-1",
        coreId: "core-1",
        spaceId: "sp-no-folder",
        folder: null,
      },
      knownRoot: { coreId: "core-1", root: "/repo/sigo" },
    });
    expect(spaceViaKnownRoot?.address).toBe("t-scratch");
  });

  test("prefers known canonical root and ignores finished Scratch terminals", () => {
    const directory = makeDirectory([
      {
        address: "t-finished",
        name: null,
        title: "",
        state: "finished",
        program: { key: "program", name: "sleep", agent: false },
        scratch: { root: "/real/repo", foregroundBusy: true },
      },
      {
        address: "t-live",
        name: null,
        title: "",
        state: "live",
        program: { key: "program", name: "sleep", agent: false },
        scratch: { root: "/real/repo", foregroundBusy: true },
      },
    ]);

    const match = findCurrentScratchTerminal({
      directory,
      focusedRoot: {
        kind: "terminal",
        environmentId: "env-1",
        coreId: "core-1",
        address: "t1",
        cwd: "/symlinked/repo/sub",
      },
      knownRoot: { coreId: "core-1", root: "/real/repo" },
    });
    expect(match?.address).toBe("t-live");
    expect(isScratchForegroundRunning(match)).toBe(true);
    expect(
      isScratchForegroundRunning({
        address: "t-finished",
        name: null,
        title: "",
        state: "finished",
        program: { key: "program", name: "sleep", agent: false },
        scratch: { root: "/real/repo", foregroundBusy: true },
      }),
    ).toBe(false);
  });
});

describe("ScratchEntry", () => {
  test("renders toggle button with shortcut chip, toggles on click, and shows pressed state when open", () => {
    const onToggle = vi.fn();
    publishFocusedTerminal(stores, {
      environmentId: "env-1",
      coreId: "core-1",
      address: "t1",
      cwd: "/repo/sigo/apps/web",
    });
    const directory = makeDirectory([
      {
        address: "t2",
        name: null,
        title: "",
        state: "live",
        program: { key: "shell", name: "zsh", agent: false },
        scratch: { root: "/repo/sigo", foregroundBusy: false },
      },
    ]);

    const { rerender } = renderWithStores(
      <ScratchEntry
        availability={{ open: false, canSummon: true, offline: false, coreLost: false }}
        directory={directory}
        session={null}
        onToggle={onToggle}
      />,
    );

    const button = screen.getByRole("button", { name: "Scratch" });
    expect(button).toHaveAttribute("data-scratch-toggle", "");
    expect(button).toHaveAttribute("aria-pressed", "false");
    expect(button).not.toBeDisabled();
    expect(button.querySelector("kbd")).not.toBeNull();
    expect(button.querySelector("[data-scratch-running-dot]")).toBeNull();

    fireEvent.click(button);
    expect(onToggle).toHaveBeenCalledOnce();

    rerender(
      <ScratchEntry
        availability={{ open: true, canSummon: true, offline: false, coreLost: false }}
        directory={directory}
        session={{
          reference: { environmentId: "env-1", coreId: "core-1", address: "t2" },
          root: "/repo/sigo",
          name: "sigo",
        }}
        onToggle={onToggle}
      />,
    );

    expect(button).toHaveAttribute("aria-pressed", "true");
    expect(button.className).toContain("bg-fill-selected");
  });

  test("shows running dot on File panes, empty tabs, and child shells while hidden", () => {
    const childShellRunningDir = makeDirectory([
      {
        address: "t2",
        name: null,
        title: "sh",
        state: "live",
        program: { key: "shell", name: "sh", agent: false },
        scratch: { root: "/repo/sigo", foregroundBusy: true },
      },
    ]);
    const idleDir = makeDirectory([
      {
        address: "t2",
        name: null,
        title: "zsh",
        state: "live",
        program: { key: "shell", name: "zsh", agent: false },
        scratch: { root: "/repo/sigo", foregroundBusy: false },
      },
    ]);

    // Focused File pane (focusedTerminal cleared, focusedRoot is kind="file").
    stores.navigationStore.setState({ focusedTerminal: undefined });
    publishFocusedRoot({
      kind: "file",
      environmentId: "env-1",
      coreId: "core-1",
      path: "/repo/sigo/src/index.ts",
      paneId: "pane-file-1",
    });

    const { rerender } = renderWithStores(
      <ScratchEntry
        availability={{ open: false, canSummon: true, offline: false, coreLost: false }}
        directory={childShellRunningDir}
        session={null}
        onToggle={() => {}}
      />,
    );

    const button = screen.getByRole("button", { name: "Scratch" });
    expect(button.querySelector("[data-scratch-running-dot]")).not.toBeNull();
    expect(button).toHaveAttribute("data-running", "true");

    // Switch to empty tab (focusedRoot is kind="space" with null folder, known via prior summon).
    publishFocusedRoot({
      kind: "space",
      environmentId: "env-1",
      coreId: "core-1",
      spaceId: "sp-empty",
      folder: null,
    });
    rerender(
      <ScratchEntry
        availability={{ open: true, canSummon: true, offline: false, coreLost: false }}
        directory={childShellRunningDir}
        session={{
          reference: { environmentId: "env-1", coreId: "core-1", address: "t2" },
          root: "/repo/sigo",
          name: "sigo",
        }}
        onToggle={() => {}}
      />,
    );
    expect(button.querySelector("[data-scratch-running-dot]")).toBeNull();

    // Hide Scratch on the empty tab: knownRoots preserves the space -> root mapping and shows the dot.
    rerender(
      <ScratchEntry
        availability={{ open: false, canSummon: true, offline: false, coreLost: false }}
        directory={childShellRunningDir}
        session={null}
        onToggle={() => {}}
      />,
    );
    expect(button.querySelector("[data-scratch-running-dot]")).not.toBeNull();

    // Child shell exits back to idle root shell: running dot disappears.
    rerender(
      <ScratchEntry
        availability={{ open: false, canSummon: true, offline: false, coreLost: false }}
        directory={idleDir}
        session={null}
        onToggle={() => {}}
      />,
    );
    expect(button.querySelector("[data-scratch-running-dot]")).toBeNull();
  });

  test("renders dimmed disabled offline state with Computer offline tooltip and no extra text label", () => {
    const onToggle = vi.fn();
    publishFocusedTerminal(stores, {
      environmentId: "env-1",
      coreId: "core-1",
      address: "t1",
      cwd: "/repo/sigo",
    });
    const runningDir = makeDirectory([
      {
        address: "t2",
        name: null,
        title: "",
        state: "live",
        program: { key: "program", name: "sleep", agent: false },
        scratch: { root: "/repo/sigo", foregroundBusy: true },
      },
    ]);

    renderWithStores(
      <ScratchEntry
        availability={{ open: false, canSummon: false, offline: true, coreLost: false }}
        directory={runningDir}
        session={null}
        onToggle={onToggle}
      />,
    );

    const button = screen.getByRole("button", { name: "Scratch, Computer offline" });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute("aria-disabled", "true");
    expect(button).toHaveAttribute("title", "Computer offline");
    expect(button.className).toContain("opacity-50");
    expect(button.querySelector("[data-scratch-running-dot]")).toBeNull();
    // Tab strip adds no text label (only the shortcut kbd chip text exists inside the button).
    const kbdText = button.querySelector("kbd")?.textContent ?? "";
    expect(button.textContent).toBe(kbdText);

    fireEvent.click(button);
    expect(onToggle).not.toHaveBeenCalled();
  });

  test("renders non-interactive core-lost state without double-dimming when outer shell dims main", () => {
    renderWithStores(
      <ScratchEntry
        availability={{ open: true, canSummon: false, offline: false, coreLost: true }}
        directory={undefined}
        session={null}
        onToggle={() => {}}
      />,
    );

    const button = screen.getByRole("button", { name: "Scratch" });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute("aria-pressed", "true");
    expect(button.className).toContain("bg-fill-selected");
    expect(button.className).not.toContain("opacity-50");
  });

  test("RemoteCoreLostBanner keeps pointer-events-auto and z-40 to sit above open Scratch sheets", () => {
    const onRetry = vi.fn();
    render(
      <div className="workbench-core-lost-layer">
        <div className="pointer-events-auto bg-surface-ground">
          <RemoteCoreLostBanner
            computerName="Workstation"
            coreStatus={{
              state: "unreachable",
              generation: 1,
              freshness: "stale",
              lastSyncedAt: 1000,
            }}
            reconnect={{ lost: true, retries: 1, secondsLeft: 3, recoveries: 0 }}
            lastFrameAt={1000}
            retrying={false}
            onRetry={onRetry}
          />
        </div>
      </div>,
    );

    const banner = screen.getByRole("region", { name: "Remote computer core unreachable" });
    expect(banner.className).toContain("z-40");
    expect(banner.className).toContain("pointer-events-auto");
    fireEvent.click(screen.getByRole("button", { name: "Retry now" }));
    expect(onRetry).toHaveBeenCalledOnce();
  });
});
