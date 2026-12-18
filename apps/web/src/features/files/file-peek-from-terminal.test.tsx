import { createFilesTreeModel, type FilesChannelClient } from "@sigo/files/client";
import type { FilesRootInfo } from "@sigo/files/contract";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";

import { environmentClient } from "../environment/environment-api.ts";
import { createWorkbenchStores, WorkbenchStoresProvider } from "../workbench/workbench-stores.tsx";
import { CodeLineViewer } from "./code-line-viewer.tsx";
import { FilePeekOverlay } from "./file-peek-overlay.tsx";
import { selectPeekPathFromRail, type FilePeekTarget } from "./file-peek-state.ts";
import { createTerminalFileLinkAction } from "./terminal-file-links.ts";

// FilePeek `fromTerminal` UI + CodeLineViewer target-line scrolling + terminal link handler (SIGO-429).

const mockGetFilesChannelClient = vi.fn();
vi.mock("./files-channel-registry.ts", () => ({
  getFilesChannelClient: (...args: unknown[]) => mockGetFilesChannelClient(...args),
}));

vi.mock("../workbench/workbench-context.ts", () => ({
  useWorkbench: () => ({
    local: true,
    client: { target: { via: "local", environmentId: "env-1" } },
    others: new Map(),
  }),
}));

vi.mock("../desktop/use-desktop-bridge.ts", () => ({
  useDesktopBridge: () => undefined,
}));

vi.mock("../workbench/focused-terminal.ts", () => ({
  useFocusedTerminal: () => undefined,
}));

afterEach(() => {
  mockGetFilesChannelClient.mockReset();
});

describe("CodeLineViewer targetLine scrolling (SIGO-429)", () => {
  test("scrolls container to targetLine and highlights the target line row", async () => {
    const lines = Array.from({ length: 200 }, (_, i) => `export const line_${i + 1} = ${i + 1};`);
    const text = lines.join("\n");

    const { container } = render(
      <CodeLineViewer path="src/long.ts" text={text} lines={lines} targetLine={140} />,
    );

    const scrollEl = container.querySelector<HTMLDivElement>('[data-slot="file-peek-code"]');
    expect(scrollEl).not.toBeNull();
    // Target line 140 sits at index 139 * 20px = 2780px; scrolling must move well past 0.
    await waitFor(() => {
      expect(scrollEl?.scrollTop).toBeGreaterThan(2000);
    });
  });

  test("scrolls to targetLine once when available and does not snap back after user scrolls during live edits", async () => {
    const lines = Array.from({ length: 200 }, (_, i) => `export const line_${i + 1} = ${i + 1};`);
    const text = lines.join("\n");

    const { container, rerender } = render(
      <CodeLineViewer path="src/long.ts" text="" lines={[]} targetLine={140} />,
    );
    const scrollEl = container.querySelector<HTMLDivElement>('[data-slot="file-peek-code"]');
    expect(scrollEl).not.toBeNull();
    expect(scrollEl?.scrollTop).toBe(0);

    // Target line becomes available after initial load: scroll once.
    rerender(<CodeLineViewer path="src/long.ts" text={text} lines={lines} targetLine={140} />);
    await waitFor(() => {
      expect(scrollEl?.scrollTop).toBeGreaterThan(2000);
    });

    // User manually scrolls away, then live agent writes append lines to the file.
    if (scrollEl) scrollEl.scrollTop = 120;
    const updatedLines = [
      ...lines,
      "export const appended_1 = 201;",
      "export const appended_2 = 202;",
    ];
    rerender(
      <CodeLineViewer
        path="src/long.ts"
        text={updatedLines.join("\n")}
        lines={updatedLines}
        targetLine={140}
      />,
    );
    expect(scrollEl?.scrollTop).toBe(120);
  });
});

describe("FilePeekOverlay fromTerminal state (FilePeek `fromTerminal`, SIGO-429)", () => {
  test("renders Opened from <terminal> + Line N status strip and highlights targetLine", async () => {
    const sampleLines = Array.from({ length: 30 }, (_, i) => `const row_${i + 1} = ${i + 1};`);
    const bytes = new TextEncoder().encode(`${sampleLines.join("\n")}\n`);
    const fakeChannel: FilesChannelClient = {
      openRoot: vi.fn(),
      listDir: vi.fn(),
      readFile: vi.fn(async () => ({
        meta: {
          root: "r-1",
          path: "apps/web/src/features/workbench/workbench-layout.tsx",
          size: bytes.byteLength,
          kind: "text" as const,
          mime: "text/plain",
          lineCount: sampleLines.length,
          totalLineCount: sampleLines.length,
          truncated: false,
          gitState: null,
          revision: 1,
          mtimeMs: 1,
          sensitive: false,
        },
        bytes,
        partial: false,
      })),
      readDiff: vi.fn(),
      search: vi.fn(),
      watchRoot: vi.fn(async () => () => undefined),
      watchChanges: vi.fn(async () => () => undefined),
      getState: () => ({ status: "open", endReason: undefined }),
      subscribe: () => () => undefined,
      dispose: () => undefined,
    };
    mockGetFilesChannelClient.mockReturnValue(fakeChannel);

    const model = createFilesTreeModel();
    const queryClient = createTestQueryClient();
    const target: FilePeekTarget = {
      environmentId: "env-1",
      rootHandle: "r-1",
      rootName: "sigo",
      rootPath: "/repo/sigo",
      path: "apps/web/src/features/workbench/workbench-layout.tsx",
      revision: 1,
      isRemoteComputer: false,
      origin: "terminal",
      sourceTerminalTitle: "pnpm dev:web",
      targetLine: 14,
    };

    const { container } = render(
      <QueryClientProvider client={queryClient}>
        <WorkbenchStoresProvider stores={createWorkbenchStores()}>
          <FilePeekOverlay
            target={target}
            model={model}
            railOpen={false}
            sidebarCollapsed={false}
            onSelectPath={() => undefined}
            onClose={() => undefined}
          />
        </WorkbenchStoresProvider>
      </QueryClientProvider>,
    );

    const strip = await screen.findByRole("status");
    expect(strip).toHaveTextContent("Opened from pnpm dev:web");
    expect(strip).toHaveTextContent("Line 14");

    await waitFor(() => {
      const targetRow = container.querySelector(
        '.file-peek-code-line[data-line-number="14"][data-target="true"]',
      );
      expect(targetRow).not.toBeNull();
    });
  });

  test("shows remote computer name in loading footer instead of 'this computer'", async () => {
    const fakeChannel: FilesChannelClient = {
      openRoot: vi.fn(),
      listDir: vi.fn(),
      readFile: vi.fn<FilesChannelClient["readFile"]>(() => new Promise(() => undefined)),
      readDiff: vi.fn(),
      search: vi.fn(),
      watchRoot: vi.fn(async () => () => undefined),
      watchChanges: vi.fn(async () => () => undefined),
      getState: () => ({ status: "open", endReason: undefined }),
      subscribe: () => () => undefined,
      dispose: () => undefined,
    };
    mockGetFilesChannelClient.mockReturnValue(fakeChannel);

    const model = createFilesTreeModel();
    const queryClient = createTestQueryClient();
    const target: FilePeekTarget = {
      environmentId: "env-remote",
      rootHandle: "r-remote",
      rootName: "repo",
      rootPath: "/repo",
      path: "src/app.ts",
      revision: 1,
      computerName: "MacBook Pro",
      isRemoteComputer: true,
      origin: "terminal",
      sourceTerminalTitle: "pnpm dev",
      targetLine: 10,
    };

    render(
      <QueryClientProvider client={queryClient}>
        <WorkbenchStoresProvider stores={createWorkbenchStores()}>
          <FilePeekOverlay
            target={target}
            model={model}
            railOpen={false}
            sidebarCollapsed={false}
            onSelectPath={() => undefined}
            onClose={() => undefined}
          />
        </WorkbenchStoresProvider>
      </QueryClientProvider>,
    );

    expect(await screen.findByText("Reading from MacBook Pro")).toBeTruthy();
  });

  test("arrow browsing from an outside-root terminal Peek switches to the Files rail active root", async () => {
    const repoBytes = new TextEncoder().encode("export const fromRepo = true;\n");
    const outsideBytes = new TextEncoder().encode("outside content\n");
    const readFile = vi.fn(async (rootHandle: string, path: string) => {
      if (rootHandle === "r-scoped" && path !== "outside.txt") {
        throw new Error("outside_root");
      }
      const bytes = rootHandle === "r-scoped" ? outsideBytes : repoBytes;
      return {
        meta: {
          root: rootHandle,
          path,
          size: bytes.byteLength,
          kind: "text" as const,
          mime: "text/plain",
          lineCount: 1,
          totalLineCount: 1,
          truncated: false,
          gitState: null,
          revision: 1,
          mtimeMs: 1,
          sensitive: false,
        },
        bytes,
        partial: false,
      };
    });
    const fakeChannel: FilesChannelClient = {
      openRoot: vi.fn(),
      listDir: vi.fn(),
      readFile,
      readDiff: vi.fn(),
      search: vi.fn(),
      watchRoot: vi.fn(async () => () => undefined),
      watchChanges: vi.fn(async () => () => undefined),
      getState: () => ({ status: "open", endReason: undefined }),
      subscribe: () => () => undefined,
      dispose: () => undefined,
    };
    mockGetFilesChannelClient.mockReturnValue(fakeChannel);

    const model = createFilesTreeModel();
    model.setFocusedRoot(
      "env-1:r-repo",
      {
        handle: "r-repo",
        name: "sigo",
        kind: "git",
        branch: "main",
        isRemoteMachine: false,
        revision: 2,
        rootPath: "/repo/sigo",
      },
      { computerName: "Workstation", isRemoteComputer: false },
    );
    model.setDirLoaded(
      "env-1:r-repo",
      "",
      [
        { name: "a.ts", path: "a.ts", kind: "file" },
        { name: "b.ts", path: "b.ts", kind: "file" },
      ],
      false,
    );
    model.focus("a.ts");

    const queryClient = createTestQueryClient();
    const transitions: FilePeekTarget[] = [];

    function Harness() {
      const [target, setTarget] = useState<FilePeekTarget | null>({
        environmentId: "env-1",
        rootHandle: "r-scoped",
        rootName: "/tmp/outside",
        rootPath: "/tmp/outside",
        path: "outside.txt",
        revision: 1,
        isRemoteComputer: false,
        origin: "terminal",
        sourceTerminalTitle: "zsh",
        sourceTerminal: { environmentId: "env-1", coreId: "core-1", terminalId: "t1" },
        targetLine: 3,
      });
      return (
        <QueryClientProvider client={queryClient}>
          <WorkbenchStoresProvider stores={createWorkbenchStores()}>
            <FilePeekOverlay
              target={target}
              model={model}
              railOpen
              sidebarCollapsed={false}
              onSelectPath={(nextPath) =>
                setTarget((current) => {
                  if (!current) return current;
                  const next = selectPeekPathFromRail(current, model.getSnapshot(), nextPath);
                  transitions.push(next);
                  return next;
                })
              }
              onClose={() => setTarget(null)}
            />
          </WorkbenchStoresProvider>
        </QueryClientProvider>
      );
    }

    render(<Harness />);
    await waitFor(() => {
      expect(readFile).toHaveBeenCalledWith("r-scoped", "outside.txt", expect.anything());
    });

    fireEvent.keyDown(window, { key: "ArrowDown" });

    await waitFor(() => {
      expect(readFile).toHaveBeenCalledWith("r-repo", "b.ts", expect.anything());
    });
    expect(transitions).toHaveLength(1);
    const next = transitions[0];
    expect(next).toMatchObject({
      environmentId: "env-1",
      rootHandle: "r-repo",
      rootName: "sigo",
      rootPath: "/repo/sigo",
      path: "b.ts",
      revision: 2,
      computerName: "Workstation",
      isRemoteComputer: false,
      origin: "rail",
      defaultView: "file",
    });
    expect(next && "sourceTerminalTitle" in next).toBe(false);
    expect(next && "sourceTerminal" in next).toBe(false);
    expect(next && "targetLine" in next).toBe(false);
  });
});

describe("createTerminalFileLinkAction (SIGO-429)", () => {
  test("resolves via FilesChannelClient, opens Peek with targetLine/sourceTerminalTitle, marks remote machine as remote, and skips aborted/missing results", async () => {
    const openedTargets: FilePeekTarget[] = [];
    const rootInfo: FilesRootInfo = {
      handle: "r-remote",
      name: "repo",
      kind: "git",
      branch: "main",
      isRemoteMachine: true,
      revision: 1,
      rootPath: "/remote/repo",
    };
    const resolveTerminalPath = vi.fn(async (_ref, target, options) => {
      if (target.value === "/missing.ts") return { found: false as const };
      if (options?.mode === "check") return { found: true as const };
      return { found: true as const, root: rootInfo, relativePath: "src/app.ts" };
    });
    const fakeChannel: FilesChannelClient = {
      openRoot: vi.fn(),
      resolveTerminalPath,
      listDir: vi.fn(),
      readFile: vi.fn(),
      readDiff: vi.fn(),
      search: vi.fn(),
      watchRoot: vi.fn(async () => () => undefined),
      watchChanges: vi.fn(async () => () => undefined),
      getState: () => ({ status: "open", endReason: undefined }),
      subscribe: () => () => undefined,
      dispose: () => undefined,
    };
    mockGetFilesChannelClient.mockReturnValue(fakeChannel);

    const action = createTerminalFileLinkAction({
      client: environmentClient({ via: "local", environmentId: "env-1" }),
      reference: { environmentId: "env-1", coreId: "machine-1", terminalId: "t1" },
      computerName: () => "Build Box",
      terminalTitle: () => "ssh box",
      openPeek: (target) => {
        openedTargets.push(target);
        return true;
      },
    });

    // Check mode verifies without opening Peek.
    expect(
      await action("check", {
        target: { kind: "path", value: "/remote/repo/src/app.ts" },
        line: 42,
        row: 0,
        startCol: 0,
        endCol: 10,
      }),
    ).toBe(true);
    expect(openedTargets).toHaveLength(0);

    // Missing target returns false and never opens Peek.
    expect(
      await action("open", {
        target: { kind: "path", value: "/missing.ts" },
        row: 0,
        startCol: 0,
        endCol: 10,
      }),
    ).toBe(false);
    expect(openedTargets).toHaveLength(0);

    // Open mode opens Peek with targetLine, sourceTerminalTitle, and isRemoteComputer=true for remote machine.
    expect(
      await action("open", {
        target: { kind: "path", value: "/remote/repo/src/app.ts" },
        line: 42,
        row: 0,
        startCol: 0,
        endCol: 10,
      }),
    ).toBe(true);
    expect(openedTargets).toEqual([
      expect.objectContaining({
        environmentId: "env-1",
        rootHandle: "r-remote",
        path: "src/app.ts",
        computerName: "Build Box",
        isRemoteComputer: true,
        origin: "terminal",
        sourceTerminalTitle: "ssh box",
        targetLine: 42,
      }),
    ]);

    // Aborted signal never opens Peek.
    const ac = new AbortController();
    ac.abort();
    expect(
      await action(
        "open",
        {
          target: { kind: "path", value: "/remote/repo/src/app.ts" },
          line: 99,
          row: 0,
          startCol: 0,
          endCol: 10,
        },
        ac.signal,
      ),
    ).toBe(false);
    expect(openedTargets).toHaveLength(1);
  });

  test("forwards rawValue for literal :digits filenames and omits targetLine when matchedLiteral is true", async () => {
    const openedTargets: FilePeekTarget[] = [];
    const rootInfo: FilesRootInfo = {
      handle: "r-local",
      name: "repo",
      kind: "git",
      branch: "main",
      isRemoteMachine: false,
      revision: 1,
      rootPath: "/repo",
    };
    const resolveTerminalPath = vi.fn(async (_ref, target) => {
      if (target.rawValue === "/repo/foo:12") {
        return {
          found: true as const,
          root: rootInfo,
          relativePath: "foo:12",
          matchedLiteral: true as const,
        };
      }
      return {
        found: true as const,
        root: rootInfo,
        relativePath: "bar",
      };
    });
    const fakeChannel: FilesChannelClient = {
      openRoot: vi.fn(),
      resolveTerminalPath,
      listDir: vi.fn(),
      readFile: vi.fn(),
      readDiff: vi.fn(),
      search: vi.fn(),
      watchRoot: vi.fn(async () => () => undefined),
      watchChanges: vi.fn(async () => () => undefined),
      getState: () => ({ status: "open", endReason: undefined }),
      subscribe: () => () => undefined,
      dispose: () => undefined,
    };
    mockGetFilesChannelClient.mockReturnValue(fakeChannel);

    const action = createTerminalFileLinkAction({
      client: environmentClient({ via: "local", environmentId: "env-1" }),
      reference: { environmentId: "env-1", coreId: "core-1", terminalId: "t1" },
      terminalTitle: () => "zsh",
      openPeek: (target) => {
        openedTargets.push(target);
        return true;
      },
    });

    await action("open", {
      target: { kind: "path", value: "/repo/foo" },
      rawValue: "/repo/foo:12",
      line: 12,
      row: 0,
      startCol: 0,
      endCol: 12,
    });
    expect(resolveTerminalPath).toHaveBeenCalledWith(
      { environmentId: "env-1", coreId: "core-1", terminalId: "t1" },
      { kind: "path", value: "/repo/foo", rawValue: "/repo/foo:12" },
      expect.objectContaining({ mode: "open" }),
    );
    expect(openedTargets[0]?.path).toBe("foo:12");
    expect(openedTargets[0] && "targetLine" in openedTargets[0]).toBe(false);

    await action("open", {
      target: { kind: "path", value: "/repo/bar" },
      rawValue: "/repo/bar:12",
      line: 12,
      row: 0,
      startCol: 0,
      endCol: 12,
    });
    expect(openedTargets[1]?.path).toBe("bar");
    expect(openedTargets[1]?.targetLine).toBe(12);
  });
});
