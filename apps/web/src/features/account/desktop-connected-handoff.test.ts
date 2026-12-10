import { createTestQueryClient } from "@sigo/state/testing";
import type { ParsedLocation } from "@tanstack/react-router";
import { afterEach, expect, test } from "vitest";

import {
  clearDesktopConnectedEntry,
  resolveDesktopConnectedRoute,
  shouldAutoOpenDesktopLink,
} from "./desktop-connected-handoff.ts";

afterEach(() => {
  clearDesktopConnectedEntry();
  window.history.replaceState(null, "", "/");
});

test("strips hash fragment and history.state credentials even when service is missing", async () => {
  const token = btoa(JSON.stringify({ identifier: "a".repeat(32), state: "state12345678" }))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
  window.history.replaceState(
    { __TSR_key: "entry-1", desktopConnected: { token }, keepMe: true },
    "",
    `/desktop/connected#token=${token}&handoff=secretWebHandoffToken123456`,
  );

  const location = {
    hash: window.location.hash,
    state: window.history.state as ParsedLocation["state"],
  } as ParsedLocation;

  const outcome = await resolveDesktopConnectedRoute({
    queryClient: createTestQueryClient(),
    service: undefined,
    location,
  });

  expect(outcome).toEqual({ kind: "missingService" });
  expect(window.location.hash).toBe("");
  expect(window.history.state).toEqual({ __TSR_key: "entry-1", keepMe: true });
});

test("shouldAutoOpenDesktopLink returns true once per entry key and resets on navigation", () => {
  expect(shouldAutoOpenDesktopLink("https://api.sigo.sh:entry-1")).toBe(true);
  expect(shouldAutoOpenDesktopLink("https://api.sigo.sh:entry-1")).toBe(false);
  expect(shouldAutoOpenDesktopLink("https://api.sigo.sh:entry-2")).toBe(true);
});
