import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { OptionSettings } from "./option-settings.tsx";
import { saveTerminalOptionMode } from "./terminal-keyboard-preferences.ts";

describe("OptionSettings", () => {
  const originalUserAgent = navigator.userAgent;

  beforeEach(() => {
    localStorage.clear();
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 Chrome/130.0.0.0",
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    Object.defineProperty(navigator, "userAgent", {
      value: originalUserAgent,
      configurable: true,
    });
    localStorage.clear();
  });

  /** Radix menus open on keyboard in jsdom. */
  function openOptionMenu() {
    fireEvent.keyDown(screen.getByRole("button", { name: /^Option key:/ }), { key: "Enter" });
  }

  test("is a value-menu row whose second line says what the current choice does", async () => {
    const user = userEvent.setup();
    render(<OptionSettings host="desktop" />);

    expect(screen.getByRole("button", { name: "Option key: Both sides native" })).toBeVisible();

    openOptionMenu();
    await user.click(screen.getByRole("menuitemradio", { name: "Both sides as Alt" }));
    expect(
      await screen.findByRole("button", { name: "Option key: Both sides as Alt" }),
    ).toBeVisible();
    expect(screen.getByText("Both Option keys send terminal Alt combinations")).toBeVisible();
  });

  test("disables side-specific choices with a note, and says a saved side waits on web before calibration", async () => {
    await saveTerminalOptionMode("web", "rightAlt");
    render(<OptionSettings host="web" />);

    expect(screen.getByRole("button", { name: "Option key: Both sides native" })).toBeVisible();
    expect(
      screen.getByText(
        'Saved "Right side only as Alt"; native until left and right are told apart',
      ),
    ).toBeVisible();

    openOptionMenu();
    expect(screen.getByRole("menuitemradio", { name: "Both sides native" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    for (const name of ["Left side only as Alt", "Right side only as Alt"])
      expect(screen.getByRole("menuitemradio", { name })).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("menuitemradio", { name: "Both sides as Alt" })).not.toHaveAttribute(
      "aria-disabled",
    );
    expect(screen.getByText(/Press each Option key once in a terminal/)).toBeVisible();
  });
});
