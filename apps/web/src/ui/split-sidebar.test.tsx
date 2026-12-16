import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, test } from "vitest";

import { nestGuideLevels, SplitSidebar, SplitSidebarNestGuide } from "./split-sidebar.tsx";

function Harness() {
  const [open, setOpen] = useState(true);
  return (
    <SplitSidebar
      aria-label="Sidebar navigation"
      top={{ slot: "top", title: "Spaces", content: <p>spaces content</p> }}
      bottom={{
        slot: "bottom",
        title: "Inbox",
        adornment: <span>3</span>,
        open,
        onOpenChange: setOpen,
        keepMounted: true,
        content: <p>inbox content</p>,
      }}
    />
  );
}

describe("SplitSidebar", () => {
  test("collapses each section independently; top section caps at 45% and bottom fills remaining height", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const spaces = screen.getByRole("button", { name: "Spaces" });
    const inbox = screen.getByRole("button", { name: /^Inbox/ });
    expect(spaces).toHaveAttribute("aria-expanded", "true");
    expect(inbox).toHaveAttribute("aria-expanded", "true");
    expect(document.querySelector('[data-slot="top"]')).toHaveClass("max-h-[45%]");
    expect(document.querySelector('[data-slot="bottom"]')).toHaveClass("flex-1");

    await user.click(spaces);
    expect(spaces).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("spaces content")).toBeNull();
    expect(inbox).toHaveAttribute("aria-expanded", "true");

    // keepMounted: content remains mounted after collapsing and is only hidden.
    await user.click(inbox);
    expect(inbox).toHaveAttribute("aria-expanded", "false");
    const content = screen.getByText("inbox content").parentElement;
    expect(content).toHaveAttribute("data-state", "closed");
    expect(content).toHaveClass("data-[state=closed]:hidden");
    await user.click(inbox);
    expect(content).toHaveAttribute("data-state", "open");
  });

  test("pins section headers outside the scrolling content containers", () => {
    render(<Harness />);
    for (const [slot, name] of [
      ["top", "Spaces"],
      ["bottom", /^Inbox/],
    ] as const) {
      const section = document.querySelector(`[data-slot="${slot}"]`);
      expect(section).toHaveClass("overflow-hidden");
      expect(section).not.toHaveClass("overflow-y-auto");
      const scroll = section?.querySelector('[data-slot="split-sidebar-scroll"]');
      expect(scroll).toHaveClass("min-h-0", "overflow-x-hidden", "overflow-y-auto");
      expect(scroll?.contains(screen.getByRole("button", { name }))).toBe(false);
    }
  });

  test("shows the thin scrollbar only while the pointer is over a section", () => {
    render(<Harness />);
    const scroll = document.querySelector('[data-slot="top"] [data-slot="split-sidebar-scroll"]');
    if (!(scroll instanceof HTMLElement)) throw new Error("missing Spaces scroll area");
    expect(scroll).toHaveClass("thin-scroll");
    expect(scroll).not.toHaveAttribute("data-pointer-inside");
    fireEvent.pointerEnter(scroll);
    expect(scroll).toHaveAttribute("data-pointer-inside");
    fireEvent.pointerLeave(scroll);
    expect(scroll).not.toHaveAttribute("data-pointer-inside");
  });

  test("nest guide lines run on only while a later row sits at that level", () => {
    // A helper, its own helper, another helper, and a last one with a child (decision 0149).
    const depths = [1, 2, 1, 1, 2];
    expect(depths.map((_, index) => nestGuideLevels(depths, index))).toEqual([
      [true],
      [true, false],
      [true],
      [false],
      [false, false],
    ]);
  });

  test("draws one elbow per nested row and a line for each level that runs on", () => {
    const { container } = render(<SplitSidebarNestGuide continues={[true, false]} />);
    expect(container.querySelectorAll('[data-slot="nest-guide-line"]')).toHaveLength(1);
    expect(container.querySelectorAll('[data-slot="nest-guide-elbow"]')).toHaveLength(1);
  });
});
