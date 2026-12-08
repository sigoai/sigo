import { render, screen } from "@testing-library/react";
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

  test("renders inset grouped Option key card and switches modes on desktop", async () => {
    const user = userEvent.setup();
    render(<OptionSettings host="desktop" />);

    const region = screen.getByRole("region", { name: "Option key" });
    expect(region.closest('[data-slot="card"]')).toBeNull();
    expect(region).toHaveAttribute("data-slot", "option-settings");
    expect(screen.getByRole("radio", { name: "Both sides native" })).toBeChecked();

    await user.click(screen.getByRole("radio", { name: "Both sides as Alt" }));
    expect(screen.getByRole("radio", { name: "Both sides as Alt" })).toBeChecked();
  });

  test("disables side-specific options and shows saved side notice on web before calibration", async () => {
    await saveTerminalOptionMode("web", "rightAlt");
    render(<OptionSettings host="web" />);

    expect(screen.getByRole("radio", { name: "Both sides native" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "Left side only as Alt" })).toBeDisabled();
    expect(screen.getByRole("radio", { name: "Right side only as Alt" })).toBeDisabled();
    expect(screen.getByRole("radio", { name: "Both sides as Alt" })).toBeEnabled();
    expect(
      screen.getByText(/The current host cannot yet tell left and right Option apart/),
    ).toBeInTheDocument();
    expect(screen.getByText(/Saved "Right side only as Alt"/)).toBeInTheDocument();
  });
});
