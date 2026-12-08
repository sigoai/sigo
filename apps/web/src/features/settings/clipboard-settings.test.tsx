import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { ClipboardSettings } from "./clipboard-settings.tsx";

beforeEach(() => {
  localStorage.clear();
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (X11; Linux x86_64)");
});

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

test("enabling copy on select from legacy settings preserves exit key and persists on reopen", async () => {
  const user = userEvent.setup();
  const key = "sigo:keyboard:web:linux";
  localStorage.setItem(key, '{"version":1,"host":"web","platform":"linux","terminalExit":"F9"}');
  const { unmount } = render(<ClipboardSettings desktop={false} />);
  const control = screen.getByRole("switch", { name: "Copy on select" });
  expect(control).not.toBeChecked();
  expect(control).toHaveAccessibleDescription(
    "When on, selecting text in a terminal copies it to the system clipboard. Applies only to this browser or desktop app.",
  );

  await user.tab();
  expect(control).toHaveFocus();
  await user.keyboard(" ");
  expect(control).toBeChecked();
  expect(JSON.parse(localStorage.getItem(key) ?? "null")).toEqual({
    version: 2,
    host: "web",
    platform: "linux",
    terminalExit: "F9",
    autoCopy: true,
  });

  unmount();
  render(<ClipboardSettings desktop={false} />);
  const restored = screen.getByRole("switch", { name: "Copy on select" });
  expect(restored).toBeChecked();
  await user.click(restored);
  expect(restored).not.toBeChecked();
  expect(JSON.parse(localStorage.getItem(key) ?? "null")).toEqual({
    version: 2,
    host: "web",
    platform: "linux",
    terminalExit: "F9",
    autoCopy: false,
  });
});

test("desktop toggle saves to desktop OS preferences while browser stays off", async () => {
  const user = userEvent.setup();
  const { unmount } = render(<ClipboardSettings desktop />);
  await user.click(screen.getByRole("switch", { name: "Copy on select" }));
  expect(JSON.parse(localStorage.getItem("sigo:keyboard:desktop:linux") ?? "null")).toEqual({
    version: 2,
    host: "desktop",
    platform: "linux",
    autoCopy: true,
  });

  unmount();
  render(<ClipboardSettings desktop={false} />);
  expect(screen.getByRole("switch", { name: "Copy on select" })).not.toBeChecked();
  expect(localStorage.getItem("sigo:keyboard:web:linux")).toBeNull();
});

test("save failure explains why and preserves switch state and focus", async () => {
  const user = userEvent.setup();
  const key = "sigo:keyboard:web:linux";
  const raw = '{"version":1,"host":"web","platform":"linux","terminalExit":"F12"}';
  localStorage.setItem(key, raw);
  render(<ClipboardSettings desktop={false} />);
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("Blocked", "SecurityError");
  });

  const control = screen.getByRole("switch", { name: "Copy on select" });
  await user.click(control);

  expect(control).not.toBeChecked();
  expect(control).toHaveFocus();
  expect(screen.getByRole("alert")).toHaveTextContent("Could not write local settings");
  expect(localStorage.getItem(key)).toBe(raw);
});
