import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";

import type { DesktopWorkbench } from "./desktop-workbench.ts";
import { WindowControls } from "./window-controls.tsx";

function desktop(titleBar: DesktopWorkbench["titleBar"]) {
  let changed: (maximized: unknown) => void = () => {};
  const run = vi.fn();
  const bridge = {
    titleBar,
    windowControls: {
      run,
      maximized: () => Promise.resolve(false),
      onMaximizedChange: (listener: (maximized: unknown) => void) => {
        changed = listener;
        return () => {};
      },
    },
  } as unknown as DesktopWorkbench;
  return { bridge, run, maximize: (value: boolean) => changed(value) };
}

test("drives the window and swaps maximize for restore while maximized", async () => {
  const { bridge, run, maximize } = desktop("custom");
  render(<WindowControls desktop={bridge} />);

  await userEvent.click(screen.getByRole("button", { name: "Minimize" }));
  await userEvent.click(screen.getByRole("button", { name: "Maximize" }));
  await userEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(run.mock.calls).toEqual([["minimize"], ["toggle-maximize"], ["close"]]);

  act(() => maximize(true));
  expect(screen.getByRole("button", { name: "Restore" })).toBeTruthy();
});

test("renders nothing where the OS draws the window controls", () => {
  const { container } = render(<WindowControls desktop={desktop("inset").bridge} />);
  expect(container.childElementCount).toBe(0);
});
