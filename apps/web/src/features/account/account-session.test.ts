import { createTestQueryClient } from "@sigo/state/testing";
import type { ParsedLocation } from "@tanstack/react-router";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import {
  accountSessionQuery,
  requireAccount,
  returnPathFor,
  saveReturnPath,
} from "./account-session.ts";
import { larkAddressFlow, launchLark, linkLark, linkWithExistingLark } from "./lark-login.ts";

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
vi.mock("./service-choice.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("./service-choice.ts")>();
  const official = new URL("https://relay.example.com");
  return {
    ...original,
    selectedService: (search: { service?: string | undefined }) =>
      original.selectedService(search) ?? official,
  };
});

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
  vi.unstubAllGlobals();
  sessionStorage.clear();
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

test("a return path names its Service as the router will read it", () => {
  const path = (service: string) => `/computers/x?service=${encodeURIComponent(service)}`;
  const own = SERVICE.origin;
  for (const allowed of ["/computers/x", path(own), path(JSON.stringify(own))])
    expect(returnPathFor(SERVICE, allowed)).toBe(allowed);
  const other = "https://evil.example";
  for (const refused of [path(other), path(JSON.stringify(other))])
    expect(returnPathFor(SERVICE, refused)).toBeUndefined();
});

const protectedPath = "/computers/env?service=https%3A%2F%2Frelay.example.com";
const choice = "lark=choice&company=Acme&pending=" + "a".repeat(43);

async function addressCallback(path: string, hash: string) {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValueOnce(
      Response.json({
        attempt: crypto.randomUUID(),
        launch: SERVICE.origin + "/v1/lark/authorize",
        name: "Payments",
      }),
    ),
  );
  saveReturnPath(SERVICE, path);
  await launchLark(SERVICE, { address: "acme" }, path);
  return requireAccount({
    queryClient: createTestQueryClient(),
    service: SERVICE,
    location: { ...locationAt("/"), hash },
  });
}

test.each([
  [choice, protectedPath, protectedPath],
  ["lark=cancelled", protectedPath, protectedPath],
  [choice, "/computers/env?service=https://other.example", undefined],
])("address callback %s only carries a same-Service return path", async (hash, path, redirect) => {
  await expect(addressCallback(path, hash)).rejects.toMatchObject({
    options: { to: "/login", search: { service: SERVICE.origin, redirect } },
  });
});

test("the phone's browser shows the account choice and keeps its return reference", async () => {
  const mobile = crypto.randomUUID();
  const hash = choice + "&mobile=" + mobile + "&browser=" + "b".repeat(43);
  await expect(
    requireAccount({
      queryClient: createTestQueryClient(),
      service: SERVICE,
      location: { ...locationAt("/"), hash },
    }),
  ).rejects.toMatchObject({ options: { to: "/login" } });
  expect(larkAddressFlow(SERVICE, "/login")).toMatchObject({
    mobile,
    result: { lark: "choice", company: "Acme" },
  });
});

test("an address link conflict preserves the destination for switching accounts", async () => {
  await expect(addressCallback(protectedPath, choice)).rejects.toMatchObject({
    options: { to: "/login" },
  });
  const signIn = new URL(SERVICE);
  linkLark(SERVICE, signIn);
  const hash = "handoff=abcdefghijklmnop&" + signIn.searchParams.toString();
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(Response.json({}, { headers: { "set-auth-token": "session" } }))
      .mockResolvedValueOnce(Response.json({ conflict: "Ada", pending: "b".repeat(43) })),
  );
  await expect(
    requireAccount({
      queryClient: createTestQueryClient(),
      service: SERVICE,
      location: { ...locationAt("/"), hash },
    }),
  ).rejects.toMatchObject({
    options: { to: "/login", search: { service: SERVICE.origin, redirect: protectedPath } },
  });
});

test("A second Workspace can authenticate the existing Account before linking the new app", async () => {
  await expect(addressCallback(protectedPath, choice)).rejects.toMatchObject({
    options: { to: "/login" },
  });
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({
        attempt: crypto.randomUUID(),
        launch: SERVICE.origin + "/v1/lark/authorize",
        name: "Books",
      }),
    )
    .mockResolvedValueOnce(Response.json({}, { headers: { "set-auth-token": "existing" } }))
    .mockResolvedValueOnce(Response.json({ linked: true, workspace: crypto.randomUUID() }));
  vi.stubGlobal("fetch", fetch);
  saveReturnPath(SERVICE, protectedPath);
  await linkWithExistingLark(SERVICE, "books");
  await expect(
    requireAccount({
      queryClient: createTestQueryClient(),
      service: SERVICE,
      location: {
        ...locationAt("/"),
        hash: "handoff=qrstuvwxyzabcdef&workspace=" + crypto.randomUUID(),
      },
    }),
  ).rejects.toMatchObject({ options: { href: protectedPath } });
  expect(fetch).toHaveBeenLastCalledWith(
    new URL("/v1/lark/decision", SERVICE),
    expect.objectContaining({
      headers: expect.objectContaining({ Authorization: "Bearer existing" }),
    }),
  );
  expect(JSON.parse(fetch.mock.calls.at(-1)?.[1].body)).toMatchObject({
    pending: "a".repeat(43),
    action: "link",
  });
});
