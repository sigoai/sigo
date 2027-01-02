import { act, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { beforeEach, expect, test, vi } from "vitest";

import { BotPageLayout, type BotPageHeading } from "./bot-page-layout.tsx";
import type { BotPanelHost } from "./bot-panel-host.ts";
import { setBotHomeWidth, useBotHomeWidth } from "./bot-panel-store.ts";
import { iris } from "./testing/iris.ts";

/** Set before a render: jsdom has no layout, so the page is as wide as this says. */
let pageWidth = 0;

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(() => pageWidth);
  setBotHomeWidth(332);
});

function Page({
  host,
  home = true,
  title,
  notRead,
}: {
  host?: BotPanelHost;
  home?: boolean;
  title?: Partial<BotPageHeading>;
  notRead?: number;
}) {
  const [open, setOpen] = useState(false);
  return (
    <BotPageLayout
      label="Iris session"
      title={{
        bot: iris,
        hindrance: undefined,
        routine: undefined,
        onBack: () => undefined,
        ...title,
      }}
      open={open}
      onOpenChange={setOpen}
      notRead={notRead}
      home={home ? <button type="button">In Bot home</button> : undefined}
      homeLabel="Iris home"
      panelHost={host}
    >
      <textarea aria-label="Message Iris" />
      <SavedWidth />
    </BotPageLayout>
  );
}

function SavedWidth() {
  return <output>{useBotHomeWidth()}</output>;
}

const toggle = () => screen.getByRole("button", { name: /^Iris, /, hidden: true });
const home = () => document.querySelector('[data-slot="bot-home"]');
const body = () => document.querySelector('[data-slot="bot-page-body"]');
const page = () => document.querySelector('[data-slot="bot-page"]');

test("beside the conversation, both stay in use", () => {
  pageWidth = 1000;
  render(<Page />);
  expect(home()).toHaveAttribute("inert");
  fireEvent.click(toggle());
  expect(page()).toHaveAttribute("data-placement", "beside");
  expect(home()).not.toHaveAttribute("inert");
  expect(body()).not.toHaveAttribute("inert");
  fireEvent.keyDown(window, { key: "Escape" });
  expect(page()).toHaveAttribute("data-panel", "open");
});

test("the name of the Bot opens Bot home, and a second press closes it", () => {
  pageWidth = 1000;
  render(<Page title={{ hindrance: "offline" }} />);
  expect(toggle()).toHaveTextContent("Irisoffline");
  expect(toggle()).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(toggle());
  expect(toggle()).toHaveAttribute("aria-expanded", "true");
  fireEvent.click(toggle());
  expect(page()).toHaveAttribute("data-panel", "closed");
});

test("the mark beside the name moves while the Bot works, and not beside the name of a Routine", () => {
  pageWidth = 1000;
  const beat = () => document.querySelector(".bot-page-capsule .bot-beat");
  const { rerender } = render(<Page title={{ working: true }} />);
  expect(toggle()).toHaveAccessibleName(/^Iris, working, /);
  expect(beat()).not.toBeNull();
  rerender(<Page title={{ working: true, hindrance: "offline" }} />);
  expect(toggle()).toHaveAccessibleName(/^Iris, offline, /);
  expect(beat()).toBeNull();
  rerender(<Page title={{ working: true, routine: "Morning digest" }} />);
  expect(beat()).toBeNull();
});

test("over the conversation of a Routine, its name stands there with the way back", () => {
  pageWidth = 1000;
  const onBack = vi.fn();
  render(<Page title={{ routine: "Morning digest", onBack }} />);
  expect(
    screen.getByRole("button", { name: "Morning digest, about this Routine" }),
  ).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(screen.getByRole("button", { name: "Back to Iris" }));
  expect(onBack).toHaveBeenCalledOnce();
});

test("over the conversation it takes the keyboard, and Esc gives it to the button", () => {
  pageWidth = 700;
  render(<Page />);
  screen.getByRole("textbox").focus();
  fireEvent.click(toggle());
  expect(page()).toHaveAttribute("data-placement", "over");
  expect(body()).toHaveAttribute("inert");
  expect(home()).toHaveFocus();

  fireEvent.keyDown(window, { key: "Escape", isComposing: true });
  // WebKit sends the key that ends a composition after it, and says so only here.
  fireEvent.keyDown(window, { key: "Escape", keyCode: 229 });
  expect(page()).toHaveAttribute("data-panel", "open");
  fireEvent.keyDown(window, { key: "Escape" });
  expect(page()).toHaveAttribute("data-panel", "closed");
  expect(body()).not.toHaveAttribute("inert");
  expect(toggle()).toHaveFocus();
});

test("a press on the veil closes it", () => {
  pageWidth = 700;
  render(<Page />);
  fireEvent.click(toggle());
  const veil = document.querySelector('[data-slot="bot-home-veil"]');
  if (!veil) throw new Error("There is no veil");
  fireEvent.click(veil);
  expect(page()).toHaveAttribute("data-panel", "closed");
  expect(toggle()).toHaveFocus();
});

test("a page that is not shown keeps the placement it had", () => {
  pageWidth = 1000;
  const { rerender } = render(<Page />);
  fireEvent.click(toggle());
  pageWidth = 0;
  rerender(<Page />);
  fireEvent(window, new Event("resize"));
  expect(page()).toHaveAttribute("data-placement", "beside");
});

test("the arrow keys change the width within what the conversation leaves", () => {
  pageWidth = 860;
  render(<Page />);
  fireEvent.click(toggle());
  const edge = screen.getByRole("separator", { name: "Resize Bot home" });
  fireEvent.keyDown(edge, { key: "ArrowLeft" });
  expect(screen.getByRole("status")).toHaveTextContent("348");
  // 860 - 480 - 12: any wider would leave the conversation less than 480px.
  fireEvent.keyDown(edge, { key: "ArrowLeft", shiftKey: true });
  expect(screen.getByRole("status")).toHaveTextContent("368");
  for (let press = 0; press < 3; press += 1) {
    fireEvent.keyDown(edge, { key: "ArrowRight", shiftKey: true });
  }
  expect(screen.getByRole("status")).toHaveTextContent("272");
});

test("a shell with its own command is told the state and can toggle it", () => {
  pageWidth = 1000;
  let listener: (() => void) | undefined;
  const report = vi.fn<BotPanelHost["report"]>();
  const host: BotPanelHost = {
    onToggle(next) {
      listener = next;
      return () => {
        listener = undefined;
      };
    },
    report,
  };
  const { rerender, unmount } = render(<Page host={host} />);
  expect(report).toHaveBeenLastCalledWith("closed");
  act(() => listener?.());
  expect(report).toHaveBeenLastCalledWith("open");
  expect(page()).toHaveAttribute("data-panel", "open");

  rerender(<Page host={host} home={false} />);
  expect(report).toHaveBeenLastCalledWith("none");
  act(() => listener?.());
  expect(report).toHaveBeenLastCalledWith("none");
  unmount();
  expect(listener).toBeUndefined();
});

test("a closed Bot home that comes back after a failure stays out of sight", () => {
  pageWidth = 1000;
  const { rerender } = render(<Page home={false} />);
  expect(home()).toBeNull();
  rerender(<Page />);
  expect(home()).toHaveStyle({ visibility: "hidden" });
  rerender(<Page home={false} />);
  rerender(<Page />);
  expect(home()).toHaveStyle({ visibility: "hidden" });
  fireEvent.click(toggle());
  expect(home()).not.toHaveStyle({ visibility: "hidden" });
});

test("over the conversation, Bot home takes the keyboard that nothing had, and hands it to the button", () => {
  pageWidth = 700;
  render(<Page />);
  expect(document.body).toHaveFocus();
  fireEvent.click(toggle());
  expect(home()).toHaveFocus();
  // What is clicked away or hidden loses the keyboard before the panel closes.
  act(() => document.querySelector<HTMLElement>('[data-slot="bot-home"]')?.blur());
  fireEvent.click(toggle());
  expect(toggle()).toHaveFocus();
});

test("the name of the Bot has the dot of Done and says how many conversations were not read", () => {
  pageWidth = 1000;
  const { rerender } = render(<Page />);
  expect(toggle().querySelector('[data-slot="status-dot"]')).toBeNull();
  rerender(<Page notRead={2} />);
  expect(toggle()).toHaveAccessibleName(
    "Iris, 2 not read, Conversations, Tasks, About and Settings",
  );
  expect(toggle().querySelector('[data-slot="status-dot"]')).toHaveAttribute("data-tone", "done");
});

test("a Side conversation has its name beside the one of the Bot, which still opens Bot home", () => {
  pageWidth = 1000;
  const onBack = vi.fn();
  render(
    <Page
      title={{
        side: {
          kind: "side",
          id: "side_refunds",
          summary: {
            id: "side_refunds",
            scope: "side",
            title: "Refunds after a partial capture",
            titleSource: "first_words",
            lastMessagePreview: "",
            lastMessageSeq: 0,
            readSeq: 0,
            unread: false,
            lastActivityAt: 0,
            archivedAt: null,
          },
        },
        onBack,
      }}
    />,
  );
  expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
    "Refunds after a partial capture",
  );
  fireEvent.click(toggle());
  expect(page()).toHaveAttribute("data-panel", "open");
  fireEvent.click(screen.getByRole("button", { name: "Back to the conversation with Iris" }));
  expect(onBack).toHaveBeenCalledOnce();
});
