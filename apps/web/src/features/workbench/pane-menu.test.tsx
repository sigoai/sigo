import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, test, vi } from "vitest";

import { PaneCard } from "../../ui/index.ts";
import { CHROME_HEADER_SELECTOR, snapshotChrome } from "./canvas-chrome.ts";
import { PaneContextMenu, PaneMenuButton, type PaneMenuProps } from "./pane-menu.tsx";
import { isInteractiveHeaderControl } from "./use-pane-drag.ts";

function stubHeaderBoxes(leaf: HTMLElement) {
  Range.prototype.getClientRects = () => [new DOMRect(36, 8, 220, 16)] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect(36, 8, 220, 16);
  vi.spyOn(leaf, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, 0, 400, 300));
  const card = leaf.querySelector<HTMLElement>('[data-slot="pane-card"]');
  if (card) {
    vi.spyOn(card, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, 0, 400, 300));
  }
  const header = leaf.querySelector<HTMLElement>(CHROME_HEADER_SELECTOR);
  if (header) {
    vi.spyOn(header, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, 0, 400, 32));
  }
  const title = leaf.querySelector<HTMLElement>('[data-slot="pane-title"]');
  if (title) {
    vi.spyOn(title, "getBoundingClientRect").mockImplementation(() => new DOMRect(36, 8, 220, 16));
  }
  const menuBtn = leaf.querySelector<HTMLElement>("[data-pane-menu]");
  if (menuBtn) {
    vi.spyOn(menuBtn, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(368, 4, 24, 24),
    );
  }
  const menuIcon = menuBtn?.querySelector<SVGElement>("svg[data-chrome-paint]");
  if (menuIcon) {
    vi.spyOn(menuIcon, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(373, 9, 14, 14),
    );
  }
}

function makeMenuProps(overrides: Partial<PaneMenuProps> = {}): PaneMenuProps {
  return {
    expanded: false,
    zoomDisabled: false,
    onToggleExpand: vi.fn(),
    split: { disabled: false, onSplit: vi.fn() },
    resize: { disabled: false, onStart: vi.fn() },
    font: {
      size: undefined,
      defaultSize: 13,
      canIncrease: true,
      canDecrease: true,
      change: vi.fn(),
      increase: vi.fn(),
      decrease: vi.fn(),
    },
    close: { disabled: false, onClose: vi.fn() },
    end: { disabled: false, onEnd: vi.fn() },
    view: {
      current: "terminal",
      chatAvailable: false,
      reason: "Chat history is not available for this agent yet",
      onView: vi.fn(),
    },
    ...overrides,
  };
}

describe("Lazy PaneMenuButton and PaneContextMenu", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test("mounts zero Radix menu listeners while closed and preserves exact 24x24 header chrome snapshot parity", () => {
    const addListenerSpy = vi.spyOn(document, "addEventListener");
    const props = makeMenuProps();

    const { container } = render(
      <div data-layout-pane="pane-1">
        <PaneContextMenu {...props}>
          <PaneCard
            status="active"
            focused
            title="Long agent task title for frame-0 truncation parity"
            agent="claude"
            menu={<PaneMenuButton {...props} />}
          >
            <div>terminal body</div>
          </PaneCard>
        </PaneContextMenu>
      </div>,
    );

    // Zero global capture keydown listeners registered by closed Radix Menu roots.
    const radixKeydownListeners = addListenerSpy.mock.calls.filter(
      ([type, , options]) =>
        type === "keydown" &&
        typeof options === "object" &&
        options !== null &&
        "capture" in options &&
        options.capture,
    );
    expect(radixKeydownListeners).toHaveLength(0);

    // PaneContextMenu must not inject an extra wrapper element around PaneCard.
    const leaf = container.querySelector<HTMLElement>('[data-layout-pane="pane-1"]')!;
    expect(leaf.firstElementChild?.getAttribute("data-slot")).toBe("pane-card");

    // Trigger button keeps its exact 24x24 (`size-6`) box and static `data-chrome-paint` ellipsis icon when idle.
    const trigger = screen.getByRole("button", { name: "Pane menu" });
    expect(trigger).toHaveAttribute("data-pane-menu", "");
    expect(trigger).toHaveAttribute("aria-haspopup", "menu");
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(trigger.className).toContain("size-6");
    const icon = trigger.querySelector("svg[data-chrome-paint]");
    expect(icon).not.toBeNull();

    stubHeaderBoxes(leaf);
    const header = leaf.querySelector<HTMLElement>(CHROME_HEADER_SELECTOR)!;
    const beforeOpenSnapshot = snapshotChrome(header, leaf);
    expect(beforeOpenSnapshot).not.toBeNull();

    // Open and close the menu: chrome snapshot after closing matches frame-0 idle snapshot identically.
    fireEvent.click(trigger);
    expect(screen.getByRole("menu", { name: "Pane menu" })).toBeInTheDocument();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });

    return waitFor(() => {
      expect(screen.queryByRole("menu")).not.toBeInTheDocument();
      const afterCloseSnapshot = snapshotChrome(header, leaf);
      expect(afterCloseSnapshot).toEqual(beforeOpenSnapshot);
    });
  });

  test("opens PaneMenuButton via click and keyboard, exposes all actions, and restores focus unless moved elsewhere", async () => {
    const user = userEvent.setup();
    const onSplit = vi.fn();
    const onToggleExpand = vi.fn();
    const props = makeMenuProps({
      onToggleExpand,
      split: { disabled: false, onSplit },
    });

    render(
      <div>
        <PaneMenuButton {...props} />
        <input aria-label="Other pane input" />
      </div>,
    );

    const trigger = screen.getByRole("button", { name: "Pane menu" });
    await user.click(trigger);

    const menu = await screen.findByRole("menu", { name: "Pane menu" });
    expect(menu).toBeVisible();
    const terminalRadio = screen.getByRole("menuitemradio", { name: "Terminal" });
    expect(terminalRadio).toHaveAttribute("aria-checked", "true");
    expect(isInteractiveHeaderControl(terminalRadio)).toBe(true);
    expect(screen.getByRole("menuitemradio", { name: /Chat/ })).toHaveAttribute("data-disabled");

    await user.click(screen.getByRole("menuitem", { name: /Split right/ }));
    expect(onSplit).toHaveBeenCalledWith("right");
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());

    // Keyboard activation focuses first enabled item, roving ArrowDown moves past disabled Chat, and Escape returns focus to `...`.
    trigger.focus();
    await user.keyboard("{ArrowDown}");
    await screen.findByRole("menu", { name: "Pane menu" });
    await waitFor(() =>
      expect(screen.getByRole("menuitemradio", { name: "Terminal" })).toHaveFocus(),
    );
    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("menuitem", { name: /Split right/ })).toHaveFocus();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
    expect(trigger).toHaveFocus();

    // If focus moves to another pane's input while closing, do not steal focus back to `...`.
    await user.click(trigger);
    await screen.findByRole("menu", { name: "Pane menu" });
    const otherInput = screen.getByLabelText("Other pane input");
    await user.click(screen.getByRole("menuitem", { name: /Zoom pane/ }));
    otherInput.focus();
    expect(onToggleExpand).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
    expect(otherInput).toHaveFocus();
  });

  test("opens PaneContextMenu on right-click, respects preventDefault, and executes items", async () => {
    const onClose = vi.fn();
    const props = makeMenuProps({
      close: { disabled: false, onClose },
    });

    render(
      <PaneContextMenu {...props}>
        <PaneCard status="idle" focused title="Shell" menu={<PaneMenuButton {...props} />}>
          <div
            data-testid="mouse-reporting-surface"
            onContextMenu={(event) => event.preventDefault()}
          >
            mouse reporting active
          </div>
          <div data-testid="normal-surface">normal terminal</div>
        </PaneCard>
      </PaneContextMenu>,
    );

    // Terminal mouse reporting calling preventDefault() suppresses the pane context menu.
    fireEvent.contextMenu(screen.getByTestId("mouse-reporting-surface"), {
      button: 2,
      clientX: 80,
      clientY: 60,
    });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();

    // Right-clicking elsewhere on the card opens the context menu and invokes the chosen action.
    fireEvent.contextMenu(screen.getByTestId("normal-surface"), {
      button: 2,
      clientX: 120,
      clientY: 90,
    });
    const closeItem = await screen.findByRole("menuitem", { name: /Close pane/ });
    fireEvent.click(closeItem);
    expect(onClose).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
  });
});
