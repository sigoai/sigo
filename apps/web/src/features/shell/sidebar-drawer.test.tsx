import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { SidebarToggle, useSidebarDrawer } from "./sidebar-drawer.tsx";

function Frame() {
  const { toggleRef, toggle, layout } = useSidebarDrawer("/computers");
  return (
    <>
      <SidebarToggle ref={toggleRef} open={layout.sidebar !== "folded"} onToggle={toggle} />
      <output>{layout.sidebar}</output>
    </>
  );
}

function resize(width: number) {
  vi.stubGlobal("innerWidth", width);
  act(() => void window.dispatchEvent(new Event("resize")));
}

const shown = () => screen.getByRole("status").textContent;

beforeEach(() => localStorage.clear());
afterEach(() => vi.unstubAllGlobals());

test("a list opened over a narrow page does not come back by itself when the window narrows again", () => {
  resize(700);
  render(<Frame />);
  expect(shown()).toBe("folded");
  fireEvent.click(screen.getByRole("button", { name: "Show sidebar" }));
  expect(shown()).toBe("over");
  resize(1200);
  expect(shown()).toBe("inline");
  resize(700);
  expect(shown()).toBe("folded");
});

test("a list that the person folded stays folded when the window widens", () => {
  resize(1200);
  render(<Frame />);
  fireEvent.click(screen.getByRole("button", { name: "Hide sidebar" }));
  resize(700);
  fireEvent.click(screen.getByRole("button", { name: "Show sidebar" }));
  expect(shown()).toBe("over");
  resize(1200);
  expect(shown()).toBe("folded");
});
