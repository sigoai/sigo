import type { TerminalView, TerminalViewEvents } from "@sigo/terminal-view";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, render, waitFor } from "@testing-library/react";
import { useEffect, useEffectEvent, useRef } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import type { EnvironmentClient } from "../environment/environment-api.ts";
import { saveTerminalAutoCopy } from "../settings/terminal-keyboard-preferences.ts";
import { runShortcut, startShortcuts } from "./shortcuts.ts";
import type { ViewerConnection } from "./terminal-session-types.ts";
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

async function mountClipboardHarness() {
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
  };

  function Harness() {
    const connection = useRef<ViewerConnection | null>(viewer);
    const viewport = useRef<HTMLDivElement | null>(null);
    const attach = useTerminalClipboard(connection, viewport, {
      target: "terminal-1",
      active: true,
      inputEnabled: true,
      report,
      reportImage: () => {},
    });
    const attachOnce = useEffectEvent(() => attach(selectionView.view));

    useEffect(() => attachOnce(), []);

    return <div ref={viewport} data-testid="terminal-viewport" />;
  }

  const root = createRootRoute({ component: Harness });
  const router = createRouter({
    routeTree: root,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const rendered = render(<RouterProvider router={router} />);
  await waitFor(() =>
    expect(document.querySelector('[data-testid="terminal-viewport"]')).toBeTruthy(),
  );

  return {
    report,
    async select(text: string) {
      await act(async () => {
        selectionView.select(text);
        await Promise.resolve();
      });
    },
    async triggerExplicitCopy() {
      let handled = false;
      await act(async () => {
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
