import { createHash, randomUUID } from "node:crypto";

import type { AccountProvider } from "@sigo/accounts/contract";
import { afterEach, expect, test } from "vitest";
import { z } from "zod";

import { createTestAccount } from "./accounts.ts";
import { APPLE_BINDINGS, fakeApple } from "./fake-apple.ts";
import { fakeGitHub } from "./fake-github.ts";
import { fakeGoogle } from "./fake-google.ts";
import { CookieJar, startService, type TestService } from "./service.ts";

// A provider that is new to an account with the same email (ADR-0130): only Google's word on a gmail.com address opens
// the account. In every other case the answer names how the account signs in.

let service: TestService | undefined;
afterEach(async () => {
  await service?.dispose();
  service = undefined;
});

async function existing(email: string, methods: readonly AccountProvider[], verified = true) {
  if (!service) throw new Error("Start the Service first");
  const db = await service.d1();
  const account = await createTestAccount(db, { email });
  await db
    .prepare("UPDATE accounts SET email_verified = ? WHERE id = ?")
    .bind(Number(verified), account.accountId)
    .run();
  for (const method of methods)
    await db
      .prepare(
        "INSERT INTO account_identities (id, account_id, provider_id, provider_account_id, created_at, updated_at) VALUES (?, ?, ?, ?, 0, 0)",
      )
      .bind(randomUUID(), account.accountId, method, "existing-" + method)
      .run();
  return account;
}

/** Follows the browser from a sign-in page until it leaves the Service, or stops at a page of the Service. */
async function browse(start: string, code: string) {
  if (!service) throw new Error("Start the Service first");
  const jar = new CookieJar();
  const started = await service.fetch(start);
  jar.store(started);
  const authorize = new URL(started.headers.get("location") ?? "");
  let next = new URL(authorize.searchParams.get("redirect_uri") ?? "");
  next.searchParams.set("code", code);
  next.searchParams.set("state", authorize.searchParams.get("state") ?? "");
  for (let hop = 0; next.origin === service.origin.origin; hop++) {
    expect(hop).toBeLessThan(4);
    const response = await service.fetch(next.pathname + next.search, {
      headers: { cookie: jar.header() },
    });
    if (response.status === 200) return { url: next, page: await response.text() };
    expect(response.status).toBe(302);
    jar.store(response);
    next = new URL(response.headers.get("location") ?? "", service.origin);
  }
  return { url: next, page: "" };
}

const fragment = (url: URL) => Object.fromEntries(new URLSearchParams(url.hash.slice(1)));

async function identities(account: string) {
  const db = await service?.d1();
  const rows = await db
    ?.prepare(
      "SELECT provider_id FROM account_identities WHERE account_id = ? ORDER BY provider_id",
    )
    .bind(account)
    .all();
  return z
    .array(z.object({ provider_id: z.string() }))
    .parse(rows?.results)
    .map((row) => row.provider_id);
}

test.each(["false", "true"])(
  "Google opens the account of its own gmail.com address, with Lark enabled=%s",
  async (lark) => {
    const google = fakeGoogle({ sub: "g-1", name: "Ada", email: "ada@gmail.com" });
    service = await startService({
      outbound: google.outbound,
      bindings: { SIGO_LARK_ENABLED: lark },
    });
    const account = await existing("ada@gmail.com", ["github"]);
    const { url } = await browse("/v1/web/sign-in/google", google.authorize());
    expect(fragment(url)).toEqual({ handoff: expect.any(String) });
    expect(await identities(account.accountId)).toEqual(["github", "google"]);
  },
);

test.each(["ada@company.example", "ada@gmail.com.example"])(
  "Google does not open the account of %s and names its methods",
  async (email) => {
    const google = fakeGoogle({ sub: "g-1", name: "Ada", email });
    service = await startService({ outbound: google.outbound });
    const account = await existing(email, ["github"]);
    const { url } = await browse("/v1/web/sign-in/google", google.authorize());
    expect(fragment(url)).toEqual({
      error: "account_exists",
      provider: "google",
      methods: "github",
    });
    expect(await identities(account.accountId)).toEqual(["github"]);
  },
);

test("GitHub does not open an account by email, not even a gmail.com one", async () => {
  const github = fakeGitHub({ id: 7, login: "ada", name: "Ada", email: "ada@gmail.com" });
  service = await startService({ outbound: github.outbound });
  const account = await existing("ada@gmail.com", ["google"]);
  const { url } = await browse("/v1/web/sign-in/github", github.authorize());
  expect(fragment(url)).toEqual({ error: "account_exists", provider: "github", methods: "google" });
  expect(await identities(account.accountId)).toEqual(["google"]);
});

test.each([
  { proof: "the provider", verified: true, emailVerified: false },
  { proof: "the account", verified: false, emailVerified: true },
])("The methods stay private while $proof has not verified the email", async (input) => {
  const google = fakeGoogle({
    sub: "g-1",
    name: "Ada",
    email: "ada@gmail.com",
    emailVerified: input.emailVerified,
  });
  service = await startService({ outbound: google.outbound });
  const account = await existing("ada@gmail.com", ["github"], input.verified);
  const { url } = await browse("/v1/web/sign-in/google", google.authorize());
  expect(fragment(url)).toEqual({ error: "account_exists", provider: "google", methods: "" });
  expect(await identities(account.accountId)).toEqual(["github"]);
});

test("Native Apple sign-in answers with the methods and creates no session", async () => {
  const apple = fakeApple({ sub: "001.ada", email: "ada@gmail.com" });
  service = await startService({ outbound: apple.outbound, bindings: APPLE_BINDINGS });
  const account = await existing("ada@gmail.com", ["google"]);
  const nonce = randomUUID();
  const credentials = await apple.authorizeNative(createHash("sha256").update(nonce).digest("hex"));
  const response = await service.fetch("/api/auth/apple/native-sign-in", {
    method: "POST",
    headers: { "Content-Type": "application/json", "expo-origin": "sigo://" },
    body: JSON.stringify({ nonce, ...credentials }),
  });
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({
    code: "account_exists",
    provider: "apple",
    methods: ["google"],
  });
  expect(response.headers.getSetCookie()).toEqual([]);
  expect(await identities(account.accountId)).toEqual(["google"]);
  // Nobody can use the grant that Apple gave for the refused sign-in.
  expect(apple.liveRefreshTokens()).toEqual([]);
});

test("The browser of a phone stops at a page that says how to go on", async () => {
  const github = fakeGitHub({ id: 7, login: "ada", name: "Ada", email: "ada@company.example" });
  service = await startService({ outbound: github.outbound });
  await existing("ada@company.example", ["google"]);
  const started = await service.fetch("/api/auth/sign-in/social", {
    method: "POST",
    headers: { "Content-Type": "application/json", "expo-origin": "sigo://" },
    body: JSON.stringify({ provider: "github", callbackURL: "sigo://auth" }),
  });
  const { url } = z.object({ url: z.url() }).parse(await started.json());
  const { url: end, page } = await browse(
    "/api/auth/expo-authorization-proxy?" + new URLSearchParams({ authorizationURL: url }),
    github.authorize(),
  );
  expect(end.pathname).toBe("/api/auth/error");
  expect(page).toContain("This email already has a Sigo account. Continue with Google to use it.");
  const crafted = await service.fetch(
    "/api/auth/error?error=account_exists&provider=google&methods=%3Cscript%3E",
  );
  expect(await crafted.text()).not.toContain("<script>");
});
