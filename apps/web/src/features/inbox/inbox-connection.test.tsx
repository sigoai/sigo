import { act, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { InboxConnection } from "./inbox-connection.tsx";

afterEach(() => vi.useRealTimers());

test("a short interruption shows nothing, a longer one shows Reconnecting", () => {
  vi.useFakeTimers();
  const { rerender } = render(<InboxConnection connection="recovering" />);
  act(() => vi.advanceTimersByTime(2_999));
  expect(screen.queryByRole("status")).toBeNull();
  rerender(<InboxConnection />);
  rerender(<InboxConnection connection="recovering" />);
  act(() => vi.advanceTimersByTime(2_999));
  expect(screen.queryByRole("status")).toBeNull();
  act(() => vi.advanceTimersByTime(1));
  expect(screen.getByRole("status").textContent).toBe("Reconnecting...");
});

test("a required update shows at once", () => {
  render(<InboxConnection connection="update-required" />);
  expect(screen.getByRole("status").textContent).toBe("Update this computer");
});
