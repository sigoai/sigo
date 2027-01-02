import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { lockHolder, withReleaseLock } from "./lock.ts";

const MINUTE = 60_000;
interface Stored {
  body: string;
  etag: string;
  written: number;
}
let stored: Stored | null;
let version: number;

/** The S3 API of R2 for one object, as its documentation describes conditional writes. */
function bucket(method: string, headers: Headers, body: string) {
  if (method === "GET") {
    if (!stored) return new Response(null, { status: 404 });
    return new Response(stored.body, {
      headers: {
        etag: stored.etag,
        date: new Date().toUTCString(),
        "last-modified": new Date(stored.written).toUTCString(),
      },
    });
  }
  if (method === "DELETE") {
    stored = null;
    return new Response(null, { status: 204 });
  }
  const match = headers.get("if-match");
  const allowed = match ? stored?.etag === match : headers.get("if-none-match") === "*" && !stored;
  if (!allowed) return new Response(null, { status: 412 });
  stored = { body, etag: `"${++version}"`, written: Date.now() };
  return new Response(null, { status: 200 });
}

beforeEach(() => {
  stored = null;
  version = 0;
  vi.useFakeTimers({ now: new Date("2027-01-02T00:00:00Z") });
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "0".repeat(32));
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "fixture");
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.stubGlobal("fetch", async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(input);
    if (url.hostname === "api.cloudflare.com")
      return Response.json({ success: true, result: { id: "token-id", status: "active" } });
    if (url.pathname !== "/sigo-release-state/lock-production.json")
      throw new Error(`Unexpected object ${url.pathname}`);
    return bucket(init.method ?? "GET", new Headers(init.headers), String(init.body ?? ""));
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function createGate() {
  let open = () => {};
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, opened };
}

/** Takes the lock and keeps it until `finish`. */
function hold(holder: string) {
  const { open, opened } = createGate();
  return { finish: open, result: withReleaseLock("production", holder, () => opened) };
}

it("makes the second release wait until the first is done", async () => {
  const first = hold("first");
  await vi.advanceTimersByTimeAsync(0);
  expect(await lockHolder("production")).toBe("first");
  const second = hold("second");
  await vi.advanceTimersByTimeAsync(MINUTE);
  expect(await lockHolder("production")).toBe("first");

  first.finish();
  await first.result;
  await vi.advanceTimersByTimeAsync(5_000);
  expect(await lockHolder("production")).toBe("second");
  second.finish();
  await second.result;
  expect(await lockHolder("production")).toBeNull();
});

it("gives up after ten minutes and names the holder", async () => {
  const first = hold("42");
  await vi.advanceTimersByTimeAsync(0);
  const use = vi.fn<() => Promise<void>>();
  const second = withReleaseLock("production", "second", use).catch((error: unknown) => error);
  await vi.advanceTimersByTimeAsync(11 * MINUTE);
  expect(String(await second)).toContain("42 still deploys to production");
  expect(use).not.toHaveBeenCalled();
  first.finish();
  await first.result;
});

it("takes over an abandoned lock, and its former holder neither deploys nor unlocks", async () => {
  let assertHeld: (() => void) | undefined;
  const gate = createGate();
  const asleep = withReleaseLock("production", "asleep", (lock) => {
    assertHeld = lock.assertHeld;
    lock.assertHeld();
    return gate.opened;
  });
  await vi.advanceTimersByTimeAsync(0);
  vi.setSystemTime(Date.now() + 30 * MINUTE);
  expect(await lockHolder("production")).toBeNull();
  const next = hold("next");
  await vi.advanceTimersByTimeAsync(0);
  expect(await lockHolder("production")).toBe("next");

  expect(() => assertHeld?.()).toThrow("held the production release lock for too long");
  gate.open();
  await asleep;
  expect(await lockHolder("production")).toBe("next");
  next.finish();
  await next.result;
});

it("leaves the lock when the release fails", async () => {
  await expect(
    withReleaseLock("production", "first", () => Promise.reject(new Error("smoke failed"))),
  ).rejects.toThrow("smoke failed");
  expect(stored).toBeNull();
});
