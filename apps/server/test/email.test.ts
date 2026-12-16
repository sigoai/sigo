import assert from "node:assert/strict";

import { CLOUD_ADMIN_SECRET_HEADER } from "@sigo/cloud-environments/contract";
import { EMAIL_TEST_PATH, emailTestResponseSchema } from "@sigo/notifications/contract";
import { afterEach, describe, test } from "vitest";

import { createTestAccount, type TestAccount } from "./accounts.ts";
import {
  startService,
  TEST_CLOUD_ADMIN_SECRET,
  type ServiceOptions,
  type TestService,
} from "./service.ts";

// Outgoing email channel (ADR-0052) through the built API Worker: the recording build injects a recording
// `EmailSender`, the official build without email configuration falls back to the no-op sender.

const WEB = "https://web.test";

// Miniflare emulates the Workers rate-limit binding with a fixed 60-second window aligned to wall-clock
// minutes. Keep this test far enough from the rollover that the window cannot reset mid-assertion.
function waitForRateLimitWindow(): Promise<void> {
  const remainder = Date.now() % 60_000;
  if (remainder < 50_000) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, 60_000 - remainder + 100));
}

function sendTestEmail(
  service: TestService,
  account: TestAccount,
  body: unknown,
  adminSecret: string | undefined = TEST_CLOUD_ADMIN_SECRET,
) {
  return service.fetch(EMAIL_TEST_PATH, {
    method: "POST",
    headers: {
      Origin: WEB,
      "Content-Type": "application/json",
      Authorization: `Bearer ${account.sessionToken}`,
      ...(adminSecret && { [CLOUD_ADMIN_SECRET_HEADER]: adminSecret }),
    },
    body: JSON.stringify(body),
  });
}

async function delivery(response: Response) {
  assert.equal(response.status, 200);
  return emailTestResponseSchema.parse(await response.json());
}

describe("Email channel", () => {
  let service: TestService | undefined;
  afterEach(async () => {
    await service?.dispose();
    service = undefined;
  });

  async function start(options: ServiceOptions = {}) {
    service = await startService({
      ...options,
      bindings: { SIGO_CLOUD_ADMIN_SECRET: TEST_CLOUD_ADMIN_SECRET, ...options.bindings },
    });
    return { service, account: await createTestAccount(await service.d1()) };
  }

  test("an injected recording sender exposes recipient, subject, bodies, and links", async () => {
    const { service, account } = await start({ email: "recording" });

    const result = await delivery(await sendTestEmail(service, account, { to: "Ada@Example.com" }));
    assert.equal(result.status, "sent");

    const [email, ...rest] = await service.sentEmails();
    assert.equal(rest.length, 0);
    assert.ok(email);
    assert.equal(email.to, "ada@example.com");
    assert.equal(email.subject, "Sigo test email");
    assert.match(email.html, /Email delivery works/);
    assert.match(email.text, /Email delivery works/);
    assert.doesNotMatch(email.text, /</);
    assert.deepEqual(email.links, [`${WEB}/`]);
    assert.ok(email.text.includes(`${WEB}/`));
  });

  test("requires the Cloud admin secret and a valid recipient before sending", async () => {
    const { service, account } = await start({ email: "recording" });

    const missing = await sendTestEmail(service, account, { to: "ada@example.com" }, "");
    assert.equal(missing.status, 403);
    assert.deepEqual(await missing.json(), { error: "admin_required" });
    const wrong = await sendTestEmail(service, account, { to: "ada@example.com" }, "wrong");
    assert.equal(wrong.status, 403);

    const invalid = await sendTestEmail(service, account, { to: "not-an-email" });
    assert.equal(invalid.status, 400);
    assert.deepEqual(await invalid.json(), { error: "invalid_request" });

    assert.deepEqual(await service.sentEmails(), []);
  });

  test("rate-limits repeated emails per recipient and per initiating account", async () => {
    await waitForRateLimitWindow();
    const { service, account } = await start({ email: "recording" });
    const second = await createTestAccount(await service.d1());

    const statuses: string[] = [];
    for (let attempt = 0; attempt < 11; attempt += 1) {
      const response = await sendTestEmail(service, account, { to: "ada@example.com" });
      statuses.push((await delivery(response)).status);
    }
    assert.deepEqual(statuses, [...Array.from({ length: 10 }, () => "sent"), "rate_limited"]);
    assert.equal((await service.sentEmails()).length, 10);

    // The recipient limit holds whoever sends, and the account limit holds whoever receives.
    const sameRecipient = await sendTestEmail(service, second, { to: "ada@example.com" });
    assert.equal((await delivery(sameRecipient)).status, "rate_limited");
    const sameAccount = await sendTestEmail(service, account, { to: "grace@example.com" });
    assert.equal((await delivery(sameAccount)).status, "rate_limited");
    const fresh = await sendTestEmail(service, second, { to: "grace@example.com" });
    assert.equal((await delivery(fresh)).status, "sent");
    assert.equal((await service.sentEmails()).length, 11);
  });

  test("a Service without email configuration starts and skips delivery", async () => {
    const { service, account } = await start();

    assert.equal((await service.fetch("/version")).status, 200);
    const result = await delivery(await sendTestEmail(service, account, { to: "ada@example.com" }));
    assert.deepEqual(result, { status: "skipped" });
  });
});
