import type { TerminalView, TerminalViewEvents } from "@sigo/terminal-view";
import {
  createMemoryHistory,
  createRootRouteWithContext,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, render, waitFor } from "@testing-library/react";
import { useEffect, useEffectEvent, useRef } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import type { DesktopWorkbench } from "../desktop/desktop-workbench.ts";
import type { EnvironmentClient } from "../environment/environment-api.ts";
import { saveTerminalAutoCopy } from "../settings/terminal-keyboard-preferences.ts";
import { runShortcut, startShortcuts } from "./shortcuts.ts";
import type { TerminalControlSnapshot, ViewerConnection } from "./terminal-session-types.ts";
import { useTerminalClipboard } from "./use-terminal-clipboard.ts";

function createSelectionView() {
  let selected = "";
  const selectionListeners = new Set<(text: string) => void>();
  const view = {
    getSelection: () => selected,
    isComposing: () => false,
    hasFocus: () => true,
    pasteBlocked: undefined,
    pasteMode: "plain",
    on<K extends keyof TerminalViewEvents>(
      type: K,
      listener: (payload: TerminalViewEvents[K]) => void,
    ) {
      if (type === "selection") {
        const handle = listener as (payload: string) => void;
        selectionListeners.add(handle);
        return () => selectionListeners.delete(handle);
      }
      return () => {};
    },
  } as unknown as TerminalView;

  return {
    view,
    select(text: string) {
      selected = text;
      for (const listener of selectionListeners) listener(text);
    },
  };
}

async function mountClipboardHarness({
  host,
  localVt,
}: {
  host?: Pick<DesktopWorkbench, "clipboard">;
  localVt?: ViewerConnection["localVt"];
} = {}) {
  const selectionView = createSelectionView();
  const report = vi.fn();
  const controller = new AbortController();
  const viewer: ViewerConnection = {
    client: {} as unknown as EnvironmentClient,
    signal: controller.signal,
    visible: true,
    visibilityRevision: 1,
    disconnect: () => {},
    terminal: selectionView.view,
    ...(localVt && { localVt }),
  };

  function Harness() {
    const connection = useRef<ViewerConnection | null>(viewer);
    const viewport = useRef<HTMLDivElement | null>(null);
    const attach = useTerminalClipboard(connection, viewport, {
      target: "terminal-1",
      active: true,
      inputEnabled: true,
      localFiles: !!host,
      report,
      reportImage: () => {},
    });
    const attachOnce = useEffectEvent(() => attach(selectionView.view));

    useEffect(() => attachOnce(), []);

    return <div ref={viewport} data-testid="terminal-viewport" tabIndex={-1} />;
  }

  const root = createRootRouteWithContext<{ host?: Pick<DesktopWorkbench, "clipboard"> }>()({
    component: Harness,
  });
  const router = createRouter({
    routeTree: root,
    context: host ? { host } : {},
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const rendered = render(<RouterProvider router={router} />);
  await waitFor(() =>
    expect(document.querySelector('[data-testid="terminal-viewport"]')).toBeTruthy(),
  );

  return {
    report,
    focus: () => rendered.getByTestId("terminal-viewport").focus(),
    async select(text: string) {
      await act(async () => {
        selectionView.select(text);
        await Promise.resolve();
      });
    },
    async triggerExplicitCopy() {
      let handled = false;
      await act(async () => {
        rendered.getByTestId("terminal-viewport").focus();
        handled = runShortcut("copy");
        await Promise.resolve();
      });
      return handled;
    },
    cleanup() {
      controller.abort();
      rendered.unmount();
    },
  };
}

let stopShortcuts: (() => void) | undefined;
const originalClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");

function setNavigatorClipboard(value: Clipboard | undefined) {
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value,
  });
}

beforeEach(() => {
  localStorage.clear();
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (X11; Linux x86_64)");
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  stopShortcuts = startShortcuts(undefined);
});

afterEach(() => {
  stopShortcuts?.();
  stopShortcuts = undefined;
  if (originalClipboard) Object.defineProperty(navigator, "clipboard", originalClipboard);
  else Reflect.deleteProperty(navigator, "clipboard");
  vi.restoreAllMocks();
  localStorage.clear();
});

test("silently ignores rejected clipboard writes on implicit copy-on-select while explicit copy reports failure", async ({
  onTestFinished,
}) => {
  const writeText = vi.fn(() => Promise.reject(new DOMException("Denied", "NotAllowedError")));
  setNavigatorClipboard({ writeText } as unknown as Clipboard);
  expect(await saveTerminalAutoCopy("web", true)).toBe("saved");

  const harness = await mountClipboardHarness();
  onTestFinished(() => harness.cleanup());

  await harness.select("selected output");
  expect(writeText).toHaveBeenCalledWith("selected output");
  expect(harness.report).not.toHaveBeenCalled();

  expect(await harness.triggerExplicitCopy()).toBe(true);
  expect(harness.report).toHaveBeenCalledTimes(1);
  expect(harness.report).toHaveBeenCalledWith(
    "Could not copy. Could not write to the system clipboard. Check permissions. Try the terminal context menu to copy.",
  );
});

test("silently ignores missing clipboard API on implicit copy-on-select while explicit copy reports unavailable", async ({
  onTestFinished,
}) => {
  setNavigatorClipboard(undefined);
  expect(await saveTerminalAutoCopy("web", true)).toBe("saved");

  const harness = await mountClipboardHarness();
  onTestFinished(() => harness.cleanup());

  await harness.select("selected output");
  expect(harness.report).not.toHaveBeenCalled();

  expect(await harness.triggerExplicitCopy()).toBe(true);
  expect(harness.report).toHaveBeenCalledTimes(1);
  expect(harness.report).toHaveBeenCalledWith(
    "Could not copy. This host cannot write to the system clipboard. Try the terminal context menu to copy.",
  );
});

test("leaves clipboard untouched when copy-on-select is off by default and writes silently when enabled", async ({
  onTestFinished,
}) => {
  const writeText = vi.fn(() => Promise.resolve());
  setNavigatorClipboard({ writeText } as unknown as Clipboard);

  const harness = await mountClipboardHarness();
  onTestFinished(() => harness.cleanup());

  await harness.select("ignored while off");
  expect(writeText).not.toHaveBeenCalled();
  expect(harness.report).not.toHaveBeenCalled();

  expect(await saveTerminalAutoCopy("web", true)).toBe("saved");

  await harness.select("copied while on");
  expect(writeText).toHaveBeenCalledTimes(1);
  expect(writeText).toHaveBeenCalledWith("copied while on");
  expect(harness.report).not.toHaveBeenCalled();
});

for (const change of ["mount", "control epoch"] as const) {
  test(`does not paste Finder files after the terminal's ${change} changes while reading`, async ({
    onTestFinished,
  }) => {
    let mount = 1;
    let epoch = 42;
    const guardedPaste = vi.fn();
    const insert = vi.fn();
    const getControlSnapshot = () => ({ owner: "self", epoch }) as const;
    const bindFileUpload = vi.fn((expected: TerminalControlSnapshot, signal: AbortSignal) =>
      expected.epoch === epoch
        ? { signal, getControlSnapshot, insert, upload: vi.fn(), dispose: vi.fn() }
        : undefined,
    );
    let finish: (() => void) | undefined;
    const read = vi.fn(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({ kind: "files", paths: ["/work/report.log"] });
        }),
    );
    const harness = await mountClipboardHarness({
      host: { clipboard: { read, readText: vi.fn(), readFile: vi.fn(), writeText: vi.fn() } },
      localVt: {
        controlSnapshot: getControlSnapshot,
        captureMount: () => {
          const original = mount;
          return () => mount === original;
        },
        guardedPaste,
        bindFileUpload,
        pasteImage: vi.fn(),
        visibilityChanged: vi.fn(),
        viewportChanged: vi.fn(),
        colorsChanged: vi.fn(),
        cellChanged: vi.fn(),
        redraw: vi.fn(),
        canRedraw: vi.fn(),
      },
    });
    onTestFinished(harness.cleanup);
    await act(async () => {
      harness.focus();
      runShortcut("paste");
    });
    expect(read).toHaveBeenCalledWith(true);
    // The same client can be the current owner again under a different control generation.
    if (change === "mount") mount++;
    else epoch++;
    await act(async () => finish?.());
    expect(guardedPaste).not.toHaveBeenCalled();
    expect(insert).not.toHaveBeenCalled();
    expect(bindFileUpload).not.toHaveBeenCalled();
  });
}
