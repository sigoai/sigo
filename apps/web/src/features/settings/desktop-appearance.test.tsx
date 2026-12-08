import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { readAppearance, startAppearance } from "./appearance.ts";
import { DesktopAppearance } from "./desktop-appearance.tsx";

// DeskAppearance: theme, density, and done-collapsed state persist to localStorage and apply `.dark` and
// `data-density` on the root element, activating the token dark scope and `[data-density="compact"]` scope.

const root = document.documentElement;

/** jsdom lacks matchMedia: substitute a switchable system scheme that dispatches `change` events like a real MediaQueryList. */
function fakeSystemScheme(initial: "dark" | "light") {
  const query = new EventTarget() as EventTarget & { matches: boolean };
  query.matches = initial === "dark";
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => query),
  );
  return (scheme: "dark" | "light") => {
    query.matches = scheme === "dark";
    query.dispatchEvent(new Event("change"));
  };
}

let stop: (() => void) | undefined;

beforeEach(() => {
  localStorage.clear();
  root.className = "";
  delete root.dataset.density;
});

afterEach(() => {
  stop?.();
  stop = undefined;
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("DesktopAppearance", () => {
  beforeEach(() => {
    stop = startAppearance();
  });

  test("defaults to Follow system and Comfortable", () => {
    render(<DesktopAppearance />);
    expect(screen.getByRole("radio", { name: "Follow system" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "Comfortable" })).toBeChecked();
    expect(root.dataset.density).toBeUndefined();
  });

  test("groups Theme, Terminal, and Layout in inset settings groups with a flat density segment thumb", () => {
    render(<DesktopAppearance />);
    for (const heading of ["Theme", "Terminal", "Layout"]) {
      const region = screen.getByRole("region", { name: heading });
      expect(region.querySelector('[data-slot="settings-group"]')).not.toBeNull();
    }
    const comfortable = screen.getByRole("radio", { name: "Comfortable" });
    const thumb = comfortable.querySelector('[data-slot="segment-thumb"]');
    expect(thumb).not.toBeNull();
    expect([...(thumb?.classList ?? [])].filter((name) => name.startsWith("shadow-"))).toEqual([]);
  });

  test("switching to Compact sets data-density=compact and switching back clears it", async () => {
    const user = userEvent.setup();
    render(<DesktopAppearance />);

    await user.click(screen.getByRole("radio", { name: "Compact" }));
    expect(root.dataset.density).toBe("compact");
    expect(screen.getByRole("radio", { name: "Compact" })).toBeChecked();
    expect(JSON.parse(localStorage.getItem("sigo:appearance") ?? "{}")).toMatchObject({
      density: "compact",
    });

    await user.click(screen.getByRole("radio", { name: "Comfortable" }));
    expect(root.dataset.density).toBeUndefined();
  });

  test("selecting Dark or Light updates the root dark class", async () => {
    const user = userEvent.setup();
    render(<DesktopAppearance />);

    await user.click(screen.getByRole("radio", { name: "Dark" }));
    expect(root.classList.contains("dark")).toBe(true);
    await user.click(screen.getByRole("radio", { name: "Light" }));
    expect(root.classList.contains("dark")).toBe(false);
    expect(screen.getByRole("radio", { name: "Light" })).toBeChecked();
  });

  test("存储里是坏值时按默认外观显示", () => {
    localStorage.setItem("sigo:appearance", '{"theme":"neon","density":3}');
    expect(readAppearance()).toEqual({
      theme: "system",
      density: "comfortable",
      terminalFont: "jetbrains-mono",
      terminalFontSize: 14,
      terminalScheme: "theme",
    });
    localStorage.setItem("sigo:appearance", "not json");
    expect(readAppearance().theme).toBe("system");
  });
});

describe("DesktopAppearance terminal section", () => {
  beforeEach(() => {
    stop = startAppearance();
  });

  test("defaults to JetBrains Mono, 14px, and Follow theme", () => {
    render(<DesktopAppearance />);
    expect(screen.getByRole("combobox", { name: "Terminal font" })).toHaveValue("jetbrains-mono");
    expect(screen.getByRole("slider", { name: "Terminal font size" })).toHaveAttribute(
      "aria-valuenow",
      "14",
    );
    expect(screen.getByText("14px")).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Follow theme" })).toBeChecked();
  });

  test("unavailable local fonts are disabled with not installed label while bundled font stays enabled", () => {
    // jsdom has no OffscreenCanvas, so SF Mono and Berkeley Mono report as not installed.
    render(<DesktopAppearance />);
    expect(screen.getByRole("option", { name: "JetBrains Mono" })).toBeEnabled();
    expect(screen.getByRole("option", { name: "SF Mono · not installed" })).toBeDisabled();
    expect(screen.getByRole("option", { name: "Berkeley Mono · not installed" })).toBeDisabled();
  });

  test("adjusting font size with arrow keys and choosing color scheme persist in sigo:appearance", async () => {
    const user = userEvent.setup();
    render(<DesktopAppearance />);
    const slider = screen.getByRole("slider", { name: "Terminal font size" });
    act(() => slider.focus());
    await user.keyboard("{ArrowRight}{ArrowRight}");
    expect(readAppearance().terminalFontSize).toBe(16);
    expect(screen.getByText("16px")).toBeInTheDocument();
    await user.keyboard("{End}");
    expect(readAppearance().terminalFontSize).toBe(20);

    await user.click(screen.getByRole("radio", { name: "High contrast" }));
    expect(screen.getByRole("radio", { name: "High contrast" })).toBeChecked();
    expect(JSON.parse(localStorage.getItem("sigo:appearance") ?? "{}")).toMatchObject({
      terminalScheme: "contrast",
      terminalFontSize: 20,
    });
  });

  test("终端三项是坏值时各自落回默认，其他项保留", () => {
    localStorage.setItem(
      "sigo:appearance",
      JSON.stringify({
        theme: "dark",
        terminalFont: "comic-sans",
        terminalFontSize: 42,
        terminalScheme: "neon",
      }),
    );
    expect(readAppearance()).toMatchObject({
      theme: "dark",
      terminalFont: "jetbrains-mono",
      terminalFontSize: 14,
      terminalScheme: "theme",
    });
    for (const size of [9, 21, 13.5, "13"]) {
      localStorage.setItem("sigo:appearance", JSON.stringify({ terminalFontSize: size }));
      expect(readAppearance().terminalFontSize).toBe(14);
    }
    localStorage.setItem("sigo:appearance", JSON.stringify({ terminalFontSize: 18 }));
    expect(readAppearance().terminalFontSize).toBe(18);
  });
});

describe("startAppearance", () => {
  test("重复调用不叠加监听，返回同一个回收函数", () => {
    stop = startAppearance();
    expect(startAppearance()).toBe(stop);
  });

  test("跟随系统时，系统深浅色变化会切换根元素的 dark class", () => {
    const setSystem = fakeSystemScheme("light");
    stop = startAppearance();
    expect(root.classList.contains("dark")).toBe(false);

    setSystem("dark");
    expect(root.classList.contains("dark")).toBe(true);
    setSystem("light");
    expect(root.classList.contains("dark")).toBe(false);
  });

  test("回收后不再跟随系统深浅色", () => {
    const setSystem = fakeSystemScheme("light");
    startAppearance()();
    setSystem("dark");
    expect(root.classList.contains("dark")).toBe(false);
  });

  test("syncs appearance when another window dispatches a storage event", () => {
    fakeSystemScheme("dark");
    stop = startAppearance();
    render(<DesktopAppearance />);
    expect(screen.getByRole("radio", { name: "Follow system" })).toBeChecked();

    const value = JSON.stringify({ theme: "light", density: "compact" });
    localStorage.setItem("sigo:appearance", value);
    act(() => {
      window.dispatchEvent(
        new StorageEvent("storage", { key: "sigo:appearance", newValue: value }),
      );
    });

    expect(screen.getByRole("radio", { name: "Light" })).toBeChecked();
    expect(root.classList.contains("dark")).toBe(false);
    expect(root.dataset.density).toBe("compact");
  });
});
