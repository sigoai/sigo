import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { observeOptionSide } from "../keyboard/terminal-option-keys.ts";
import { OptionSettings } from "./option-settings.tsx";
import { readTerminalOptionMode, saveTerminalOptionMode } from "./terminal-keyboard-preferences.ts";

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

  test("before the sides are told apart, one Option keys row sets both, with a note on how to split them", async () => {
    const user = userEvent.setup();
    render(<OptionSettings host="web" />);

    const both = screen.getByRole("radiogroup", { name: "Option keys" });
    expect(screen.queryByRole("radiogroup", { name: "Left Option key" })).toBeNull();
    expect(screen.getByRole("radio", { name: "Acts as Alt" })).toBeChecked();
    expect(
      screen.getByText("Alt is what terminal programs read for shortcuts like Alt+B"),
    ).toBeVisible();
    expect(screen.getByText(/press each Option key once in a terminal/)).toBeVisible();

    await user.click(screen.getByRole("radio", { name: "Types characters" }));
    expect(both).toBeVisible();
    expect(await screen.findByRole("radio", { name: "Types characters" })).toBeChecked();
    expect(readTerminalOptionMode("web")).toBe("native");
  });

  test("a saved side waits, and says so, until the sides are told apart", async () => {
    await saveTerminalOptionMode("web", "rightAlt");
    render(<OptionSettings host="web" />);

    expect(screen.getByRole("radio", { name: "Types characters" })).toBeChecked();
    expect(
      screen.getByText(
        "Saved: right Option acts as Alt. It takes effect once Sigo tells left and right apart: press each Option key once in a terminal",
      ),
    ).toBeVisible();
  });

  test("once both sides are seen, each Option key has its own two-way row", async () => {
    const user = userEvent.setup();
    await saveTerminalOptionMode("desktop", "native");
    render(<OptionSettings host="desktop" />);
    act(() => {
      observeOptionSide("desktop", "left");
      observeOptionSide("desktop", "right");
    });

    const left = screen.getByRole("radiogroup", { name: "Left Option key" });
    const right = screen.getByRole("radiogroup", { name: "Right Option key" });
    expect(screen.queryByRole("radiogroup", { name: "Option keys" })).toBeNull();
    expect(screen.queryByText(/press each Option key once/)).toBeNull();

    await user.click(within(right).getByRole("radio", { name: "Acts as Alt" }));
    expect(readTerminalOptionMode("desktop")).toBe("rightAlt");
    await user.click(within(left).getByRole("radio", { name: "Acts as Alt" }));
    expect(readTerminalOptionMode("desktop")).toBe("bothAlt");
    await user.click(within(right).getByRole("radio", { name: "Types characters" }));
    expect(readTerminalOptionMode("desktop")).toBe("leftAlt");
  });
});
