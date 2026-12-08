import { createTestQueryClient } from "@sigo/state/testing";
import type { ParsedLocation } from "@tanstack/react-router";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { accountSessionQuery, requireAccount } from "./account-session.ts";

// Account session cache (SIGO-118 A1): the workbench has no active session subscriber, so the cache must not be garbage-collected while idle;
// otherwise every navigation after a few minutes idle would block on re-fetching the session, and a single fetch failure would replace the whole page with a route error state, unmounting the sidebar and terminal streams.

const sessionReads = vi.hoisted(() => ({ count: 0, fail: false }));

vi.mock("./account-api.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./account-api.ts")>()),
  readAccountSession: async () => {
    sessionReads.count += 1;
    if (sessionReads.fail) throw new TypeError("offline");
    return {
      user: { id: "u1", name: "Ada", email: "ada@example.com" },
      session: { expiresAt: new Date("2030-01-01T00:00:00Z") },
    };
  },
}));

const SERVICE = new URL("https://relay.example.com");

/** The guard only reads pathname, search, and hash; other fields are irrelevant to this case. */
function locationAt(pathname: string): ParsedLocation {
  const location: Pick<ParsedLocation, "pathname" | "search" | "searchStr" | "hash" | "href"> = {
    pathname,
    search: {},
    searchStr: "",
    hash: "",
    href: pathname,
  };
  return location as ParsedLocation;
}

beforeEach(() => {
  vi.useFakeTimers();
  sessionReads.count = 0;
  sessionReads.fail = false;
});

afterEach(() => {
  vi.useRealTimers();
});

test("会话缓存闲置很久也不回收，导航时不再重取会话", async () => {
  const queryClient = createTestQueryClient();
  const location = locationAt("/computers/env");
  await requireAccount({ queryClient, service: SERVICE, location });
  expect(sessionReads.count).toBe(1);

  // Far beyond React Query's default 5-minute gcTime; afterwards the session service becomes unreachable.
  await vi.advanceTimersByTimeAsync(60 * 60_000);
  sessionReads.fail = true;

  await expect(
    requireAccount({ queryClient, service: SERVICE, location }),
  ).resolves.toBeUndefined();
  expect(sessionReads.count).toBe(1);
});

test("退出后缓存置空，守卫去登录页且带上原地址", async () => {
  const queryClient = createTestQueryClient();
  const location = locationAt("/computers/env");
  await requireAccount({ queryClient, service: SERVICE, location });
  queryClient.setQueryData(accountSessionQuery(SERVICE).queryKey, null);

  await expect(requireAccount({ queryClient, service: SERVICE, location })).rejects.toMatchObject({
    options: { to: "/login", search: { redirect: "/computers/env" } },
  });
  expect(sessionReads.count).toBe(1);
});
