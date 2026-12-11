import { act, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { startShortcuts, useShortcut } from "../shortcuts.ts";
import { claimScratchFocus, releaseScratchFocus, useScratchFocused } from "./scratch-focus.ts";

describe("scratch toggle-pane-zoom coordination", () => {
  let stop: () => void;

  beforeEach(() => {
    stop = startShortcuts(undefined);
  });

  afterEach(() => {
    stop();
  });

  test("routes toggle-pane-zoom cleanly between layout and Scratch without colliding on the single-handler rule", () => {
    const paneZoom = vi.fn();
    const scratchZoom = vi.fn();

    function Harness({ paneCanZoom }: { readonly paneCanZoom: boolean }) {
      const scratchFocused = useScratchFocused();
      useShortcut("toggle-pane-zoom", paneZoom, {
        available: paneCanZoom,
        registered: !scratchFocused,
      });
      useShortcut("toggle-pane-zoom", scratchZoom, {
        available: true,
        registered: scratchFocused,
      });
      return (
        <div>
          <textarea data-terminal-input-active aria-label="Pane input" />
          <section className="scratch-sheet" role="dialog" tabIndex={-1} aria-label="Scratch">
            <button type="button">Zoom Scratch</button>
            <textarea data-terminal-input-active aria-label="Scratch input" />
          </section>
        </div>
      );
    }

    const { getByLabelText, getByRole } = render(<Harness paneCanZoom={true} />);
    const paneInput = getByLabelText("Pane input");
    const scratchInput = getByLabelText("Scratch input");
    const zoomButton = getByRole("button", { name: "Zoom Scratch" });

    // Before Scratch claims focus, Ctrl+Shift+Enter targets the layout pane.
    paneInput.focus();
    fireEvent.keyDown(paneInput, {
      key: "Enter",
      code: "Enter",
      ctrlKey: true,
      shiftKey: true,
    });
    expect(paneZoom).toHaveBeenCalledTimes(1);
    expect(scratchZoom).not.toHaveBeenCalled();

    // Claim focus in Scratch: toggle-pane-zoom routes to Scratch from both its terminal input and header button.
    const token = Symbol("scratch");
    act(() => {
      claimScratchFocus(token);
    });

    scratchInput.focus();
    const fromTerminal = fireEvent.keyDown(scratchInput, {
      key: "Enter",
      code: "Enter",
      ctrlKey: true,
      shiftKey: true,
    });
    expect(fromTerminal).toBe(false);
    expect(scratchZoom).toHaveBeenCalledTimes(1);
    expect(paneZoom).toHaveBeenCalledTimes(1);

    zoomButton.focus();
    const fromHeaderButton = fireEvent.keyDown(zoomButton, {
      key: "Enter",
      code: "Enter",
      ctrlKey: true,
      shiftKey: true,
    });
    expect(fromHeaderButton).toBe(false);
    expect(scratchZoom).toHaveBeenCalledTimes(2);

    // Release focus: toggle-pane-zoom returns cleanly to the layout pane.
    act(() => {
      releaseScratchFocus(token);
    });

    paneInput.focus();
    fireEvent.keyDown(paneInput, {
      key: "Enter",
      code: "Enter",
      ctrlKey: true,
      shiftKey: true,
    });
    expect(paneZoom).toHaveBeenCalledTimes(2);
    expect(scratchZoom).toHaveBeenCalledTimes(2);
  });

  test("allows toggle-scratch while focused inside File Peek or Terminal Peek, but blocks inside modal dialogs", () => {
    const toggleScratch = vi.fn();

    function PeekDialogHarness() {
      useShortcut("toggle-scratch", toggleScratch);
      return (
        <div>
          <section className="file-peek-sheet" role="dialog" tabIndex={-1} aria-label="File peek">
            <button type="button">Close peek</button>
          </section>
          <section className="terminal-peek" role="dialog" tabIndex={-1} aria-label="Terminal peek">
            <button type="button">Close terminal peek</button>
          </section>
          <section role="dialog" tabIndex={-1} aria-label="Modal dialog">
            <button type="button">Modal action</button>
          </section>
        </div>
      );
    }

    const { getByRole } = render(<PeekDialogHarness />);
    const filePeekBtn = getByRole("button", { name: "Close peek" });
    filePeekBtn.focus();
    expect(fireEvent.keyDown(filePeekBtn, { key: "`", code: "Backquote", ctrlKey: true })).toBe(
      false,
    );
    expect(toggleScratch).toHaveBeenCalledTimes(1);

    const terminalPeekBtn = getByRole("button", { name: "Close terminal peek" });
    terminalPeekBtn.focus();
    expect(fireEvent.keyDown(terminalPeekBtn, { key: "`", code: "Backquote", ctrlKey: true })).toBe(
      false,
    );
    expect(toggleScratch).toHaveBeenCalledTimes(2);

    const modalBtn = getByRole("button", { name: "Modal action" });
    modalBtn.focus();
    expect(fireEvent.keyDown(modalBtn, { key: "`", code: "Backquote", ctrlKey: true })).toBe(true);
    expect(toggleScratch).toHaveBeenCalledTimes(2);
  });
});
