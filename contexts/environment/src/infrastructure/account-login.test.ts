import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setImmediate } from "node:timers/promises";

import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { loadAccountLink } from "./account-link.ts";
import { linkEnvironmentToAccount, unlinkEnvironmentFromAccount } from "./account-login.ts";

const origin = new URL("https://service.test");
const account = { id: "account", name: "Test account", email: "account@example.test" };
let stateDirectory: string;

beforeEach(() => {
  stateDirectory = mkdtempSync(join(tmpdir(), "sigo-account-link-"));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  rmSync(stateDirectory, { recursive: true, force: true });
});

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function accountService() {
  const state = {
    etag: '"legacy-1000"' as string | null,
    approve: Promise.resolve(),
    onRegister: (): Promise<void> => Promise.resolve(),
    failDelete: false,
    unlinkSession: deferred(),
  };
  vi.stubGlobal("fetch", async (url: URL, init: RequestInit): Promise<Response> => {
    switch (url.pathname) {
      case "/api/auth/get-session":
        if (new Headers(init.headers).get("Authorization") === "Bearer unlink-session") {
          state.unlinkSession.resolve();
        }
        return Response.json({ user: account, session: { expiresAt: "2099-01-01" } });
      case "/api/auth/device/code":
        return Response.json({
          device_code: "test-code",
          user_code: "TESTCODE",
          verification_uri: "https://web.test/device",
          verification_uri_complete: "https://web.test/device?user_code=TESTCODE",
          expires_in: 60,
          interval: 1,
        });
      case "/api/auth/device/token":
        await state.approve;
        return Response.json({ access_token: "unlink-session", token_type: "Bearer" });
      case "/api/auth/sign-out":
        return Response.json({ success: true });
      case "/v1/environment-link":
        return Response.json(
          { linked: state.etag !== null },
          state.etag ? { headers: { ETag: state.etag } } : undefined,
        );
      case "/v1/account/environments":
        state.etag ??= '"legacy-3000"';
        await state.onRegister();
        return Response.json({ environmentId: "environment" });
      default:
        if (init.method !== "DELETE") throw new Error(`Unexpected request to ${url.pathname}`);
        if (state.failDelete) return Response.json({ error: "unlink_pending" }, { status: 503 });
        if (state.etag && new Headers(init.headers).get("If-Match") !== state.etag)
          return Response.json({ error: "link_changed" }, { status: 412 });
        state.etag = null;
        return new Response(null, { status: 204 });
    }
  });
  return state;
}

function register() {
  return linkEnvironmentToAccount({
    service: origin,
    bearer: "register-session",
    stateDirectory,
    name: "Test computer",
    origin: { kind: "development", hostKey: "h".repeat(43), label: "test" },
  });
}

function startUnlink(signal?: AbortSignal) {
  const code = deferred();
  const result = unlinkEnvironmentFromAccount({
    stateDirectory,
    onCode: () => code.resolve(),
    ...(signal && { signal }),
  });
  return { code: code.promise, result };
}

test("unlink records the tombstone after the same remote link is registered again", async () => {
  const service = accountService();
  await register();
  const original = loadAccountLink(stateDirectory);
  expect(original).toBeDefined();
  const approval = deferred();
  service.approve = approval.promise;
  const unlink = startUnlink();
  await unlink.code;
  await expect.poll(() => Date.now()).toBeGreaterThan(original?.linkedAt.getTime() ?? 0);
  await register();
  expect(service.etag).toBe('"legacy-1000"');

  approval.resolve();
  await expect(unlink.result).resolves.toEqual({ kind: "unlinked" });
  expect(service.etag).toBeNull();
  expect(loadAccountLink(stateDirectory)?.unlinkedAt).toBeInstanceOf(Date);
});

test("a delayed registration response cannot overwrite the unlink tombstone", async () => {
  const service = accountService();
  await register();
  const accepted = deferred();
  const reply = deferred();
  service.onRegister = () => {
    accepted.resolve();
    return reply.promise;
  };
  const registration = register();
  await accepted.promise;
  const unlink = startUnlink();
  await service.unlinkSession.promise;
  // Drain the authorized unlink's immediate continuations while the POST reply is still held.
  await setImmediate();
  reply.resolve();

  await expect(registration).resolves.toMatchObject({ kind: "linked" });
  await expect(unlink.result).resolves.toEqual({ kind: "unlinked" });
  expect(service.etag).toBeNull();
  expect(loadAccountLink(stateDirectory)?.unlinkedAt).toBeInstanceOf(Date);
});

test("confirmation for a previous generation preserves the replacement", async () => {
  const service = accountService();
  await register();
  const approval = deferred();
  service.approve = approval.promise;
  const unlink = startUnlink();
  await unlink.code;
  service.etag = '"legacy-2000"';
  await register();
  const replacement = loadAccountLink(stateDirectory);

  approval.resolve();
  await expect(unlink.result).resolves.toEqual({ kind: "link_changed" });
  expect(service.etag).toBe('"legacy-2000"');
  expect(loadAccountLink(stateDirectory)).toEqual(replacement);
});

test("failed unlink leaves the link retryable and releases the mutation lock", async () => {
  const service = accountService();
  await register();
  const original = loadAccountLink(stateDirectory);
  service.failDelete = true;
  await expect(startUnlink().result).rejects.toThrow("Could not unlink this computer");
  expect(loadAccountLink(stateDirectory)).toEqual(original);

  service.failDelete = false;
  await expect(startUnlink().result).resolves.toEqual({ kind: "unlinked" });
  expect(loadAccountLink(stateDirectory)?.unlinkedAt).toBeInstanceOf(Date);
});

test.each(["abort", "timeout"] as const)(
  "an unlink can retry after %s while waiting for a registration",
  async (interruption) => {
    const service = accountService();
    await register();
    const original = loadAccountLink(stateDirectory);
    const accepted = deferred();
    const reply = deferred();
    service.onRegister = () => {
      accepted.resolve();
      return reply.promise;
    };
    const registration = register();
    await accepted.promise;
    const controller = new AbortController();
    if (interruption === "timeout") vi.useFakeTimers({ toFake: ["performance"] });
    const unlink = startUnlink(controller.signal);
    const outcome = unlink.result.catch((error: unknown) => error);
    try {
      await service.unlinkSession.promise;
      await setImmediate();
      expect(loadAccountLink(stateDirectory)).toEqual(original);
      if (interruption === "timeout") vi.advanceTimersByTime(15_100);
      else controller.abort();
      await expect(outcome).resolves.toMatchObject({
        message: expect.stringMatching(
          interruption === "timeout"
            ? /Another account link operation is still running/
            : /aborted/i,
        ),
      });
      expect(service.etag).toBe('"legacy-1000"');
    } finally {
      vi.useRealTimers();
      reply.resolve();
      await registration;
    }
    await expect(startUnlink().result).resolves.toEqual({ kind: "unlinked" });
    expect(loadAccountLink(stateDirectory)?.unlinkedAt).toBeInstanceOf(Date);
  },
);

test("linking persists the linked account display name and migrates legacy tables without account_name", async () => {
  accountService();
  await register();
  expect(loadAccountLink(stateDirectory)).toMatchObject({
    service: origin.origin,
    accountId: account.id,
    accountName: account.name,
  });

  // Simulate a pre-upgrade environment.sqlite created before account_name existed.
  const legacyDir = mkdtempSync(join(tmpdir(), "sigo-account-link-legacy-"));
  try {
    const db = new DatabaseSync(join(legacyDir, "environment.sqlite"));
    db.exec(`
      CREATE TABLE account_link (
        singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
        service TEXT NOT NULL, account_id TEXT NOT NULL, linked_at INTEGER NOT NULL,
        unlinked_at INTEGER
      );
      INSERT INTO account_link (singleton, service, account_id, linked_at, unlinked_at)
      VALUES (1, 'https://service.test', 'legacy-account', 1700000000000, NULL);
    `);
    db.close();
    const loaded = loadAccountLink(legacyDir);
    expect(loaded).toMatchObject({
      service: "https://service.test",
      accountId: "legacy-account",
    });
    expect(loaded?.accountName).toBeUndefined();
  } finally {
    rmSync(legacyDir, { recursive: true, force: true });
  }
});
