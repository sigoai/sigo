import assert from "node:assert/strict";

import { afterEach, describe, test } from "vitest";

import { createTestAccount, type TestAccount } from "./accounts.ts";
import { startService, type TestService } from "./service.ts";

const WEB = "https://web.test";
const CLIENT_ID = "sigo-cli";
const DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";
/** Per-IP 4-second cap for `/device/token` (see customRules in contexts/accounts/src/infrastructure/auth.ts). */
const DEVICE_TOKEN_RATE_LIMIT = 10;

interface DeviceCode {
  device_code: string;
  user_code: string;
  verification_uri: string;
  verification_uri_complete: string;
  expires_in: number;
  interval: number;
}

function json(body: unknown) {
  return { "Content-Type": "application/json", body: JSON.stringify(body) };
}

/** CLI (`sigo login`) requests a device code: no Origin header and no session. */
async function requestCode(service: TestService, clientId = CLIENT_ID) {
  const { body, ...headers } = json({ client_id: clientId });
  return service.fetch("/api/auth/device/code", { method: "POST", headers, body });
}

/** CLI polls once. */
async function poll(service: TestService, deviceCode: string) {
  const { body, ...headers } = json({
    grant_type: DEVICE_GRANT,
    device_code: deviceCode,
    client_id: CLIENT_ID,
  });
  const response = await service.fetch("/api/auth/device/token", {
    method: "POST",
    headers,
    body,
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

/** Web confirmation page: fetches code status with Bearer (claiming the code for the current account), then approves or denies. */
function webRequest(service: TestService, account: TestAccount, path: string, payload?: unknown) {
  return service.fetch(path, {
    method: payload === undefined ? "GET" : "POST",
    headers: {
      Origin: WEB,
      Authorization: `Bearer ${account.sessionToken}`,
      ...(payload !== undefined && { "Content-Type": "application/json" }),
    },
    ...(payload !== undefined && { body: JSON.stringify(payload) }),
  });
}

function review(service: TestService, account: TestAccount, userCode: string) {
  return webRequest(service, account, `/api/auth/device?user_code=${userCode}`);
}

function decide(
  service: TestService,
  account: TestAccount,
  decision: "approve" | "deny",
  userCode: string,
) {
  return webRequest(service, account, `/api/auth/device/${decision}`, { userCode });
}

/** Skip the polling interval by backdating the last poll timestamp instead of waiting 5 real seconds. */
async function skipInterval(service: TestService, deviceCode: string) {
  const d1 = await service.d1();
  await d1
    .prepare("UPDATE device_authorizations SET last_polled_at = ? WHERE device_code = ?")
    .bind(Date.now() - 60_000, deviceCode)
    .run();
}

// Seam 1: full device code polling flow (RFC 8628) for `sigo login`, all through the Worker's HTTP entrypoint.
describe("设备码登录", () => {
  let service: TestService | undefined;
  afterEach(async () => {
    await service?.dispose();
    service = undefined;
  });

  test("短码指向 Web 确认页；待确认时轮询得到 authorization_pending，过快轮询得到 slow_down", async () => {
    service = await startService();
    const response = await requestCode(service);
    assert.equal(response.status, 200);
    const code = (await response.json()) as DeviceCode;
    assert.match(code.user_code, /^[A-Z2-9]{8}$/);
    assert.equal(code.verification_uri, `${WEB}/device?service=https%3A%2F%2Fservice.test`);
    assert.equal(
      code.verification_uri_complete,
      `${WEB}/device?service=https%3A%2F%2Fservice.test&user_code=${code.user_code}`,
    );
    assert.equal(code.interval, 5);
    assert.equal(code.expires_in, 600);

    assert.deepEqual((await poll(service, code.device_code)).body.error, "authorization_pending");
    assert.deepEqual((await poll(service, code.device_code)).body.error, "slow_down");
  });

  test("只接受 sigo CLI 的 client_id", async () => {
    service = await startService();
    const response = await requestCode(service, "someone-else");
    assert.equal(response.status, 400);
    assert.equal(((await response.json()) as { error: string }).error, "invalid_client");
  });

  test("Web 确认后，轮询拿到确认账号的 Bearer 会话，设备码只能兑换一次", async () => {
    service = await startService();
    const account = await createTestAccount(await service.d1(), { name: "ada" });
    const code = (await (await requestCode(service)).json()) as DeviceCode;

    const pending = await review(service, account, code.user_code);
    assert.equal(pending.status, 200);
    assert.equal(pending.headers.get("access-control-allow-origin"), WEB);
    const reviewed = (await pending.json()) as { status: string; client_id: string };
    assert.deepEqual([reviewed.status, reviewed.client_id], ["pending", CLIENT_ID]);

    assert.equal((await decide(service, account, "approve", code.user_code)).status, 200);
    await skipInterval(service, code.device_code);
    const approved = await poll(service, code.device_code);
    assert.equal(approved.status, 200);
    assert.equal(approved.body.token_type, "Bearer");
    const session = await service.fetch("/api/auth/get-session", {
      headers: { Authorization: `Bearer ${String(approved.body.access_token)}` },
    });
    const body = (await session.json()) as { user: { id: string } };
    assert.equal(body.user.id, account.accountId);

    await skipInterval(service, code.device_code);
    assert.equal((await poll(service, code.device_code)).body.error, "invalid_grant");
  });

  test("a device-code bearer remains ineligible for public review with an app Origin", async () => {
    service = await startService({
      bindings: {
        SIGO_EXPLAINERS_ENABLED: "true",
        SIGO_PUBLIC_EXPLAINERS_ENABLED: "true",
        SIGO_PUBLIC_EXPLAINERS_ORIGIN: "https://pages.sigo.sh",
      },
    });
    const owner = await createTestAccount(await service.d1());
    const code = (await (await requestCode(service)).json()) as DeviceCode;
    await review(service, owner, code.user_code);
    assert.equal((await decide(service, owner, "approve", code.user_code)).status, 200);
    const issued = await poll(service, code.device_code);
    assert.equal(issued.status, 200);
    const draft = await webRequest(service, owner, "/v1/explainers", {
      title: "Public request test",
      html: "<p>Review</p>",
      sourceNote: "Source.",
    });
    assert.equal(draft.status, 201);
    const { id } = (await draft.json()) as { id: string };
    const attempted = await webRequest(
      service,
      { ...owner, sessionToken: String(issued.body.access_token) },
      `/v1/explainers/${id}/public-link`,
      { action: "review", author: false },
    );
    assert.equal(attempted.status, 403);
    assert.deepEqual(await attempted.json(), { code: "APP_SESSION_REQUIRED" });
  });

  test("Web 拒绝后轮询得到 access_denied，之后设备码失效", async () => {
    service = await startService();
    const account = await createTestAccount(await service.d1());
    const code = (await (await requestCode(service)).json()) as DeviceCode;
    await review(service, account, code.user_code);
    assert.equal((await decide(service, account, "deny", code.user_code)).status, 200);

    const denied = await poll(service, code.device_code);
    assert.deepEqual([denied.status, denied.body.error], [400, "access_denied"]);
    await skipInterval(service, code.device_code);
    assert.equal((await poll(service, code.device_code)).body.error, "invalid_grant");
  });

  test("过期后轮询得到 expired_token，Web 也无法再确认", async () => {
    service = await startService();
    const account = await createTestAccount(await service.d1());
    const code = (await (await requestCode(service)).json()) as DeviceCode;
    const d1 = await service.d1();
    await d1
      .prepare("UPDATE device_authorizations SET expires_at = ? WHERE device_code = ?")
      .bind(Date.now() - 1000, code.device_code)
      .run();

    const reviewed = await review(service, account, code.user_code);
    assert.equal(reviewed.status, 400);
    assert.equal(((await reviewed.json()) as { error: string }).error, "expired_token");
    const expired = await poll(service, code.device_code);
    assert.deepEqual([expired.status, expired.body.error], [400, "expired_token"]);
  });

  test("按 5 秒间隔持续轮询（轮数是限流上限的两倍多）也不会被限流", async () => {
    service = await startService();
    const code = (await (await requestCode(service)).json()) as DeviceCode;
    const d1 = await service.d1();
    // Each round, backdate both the device code's last_polled_at and the rate limit's last_request by 5s instead of waiting in real time.
    // After backdating, every round has identical state (4s counter window resets each round), so polling for 10 minutes (120 rounds)
    // is equivalent to this loop: exceeding the window cap will trip the limiter if the counter failed to reset, without risking timeouts under load.
    const rounds = DEVICE_TOKEN_RATE_LIMIT * 2 + 1;
    assert.ok(rounds < code.expires_in / code.interval);
    for (let round = 0; round < rounds; round += 1) {
      await d1.batch([
        d1
          .prepare("UPDATE device_authorizations SET last_polled_at = last_polled_at - 5000")
          .bind(),
        d1.prepare("UPDATE rate_limits SET last_request = last_request - 5000").bind(),
      ]);
      const polled = await poll(service, code.device_code);
      assert.deepEqual(
        [round, polled.status, polled.body.error],
        [round, 400, "authorization_pending"],
      );
    }
  });

  test("同一 IP 连续猛刷轮询，4 秒内第 11 次被限流", async () => {
    service = await startService();
    const code = (await (await requestCode(service)).json()) as DeviceCode;
    for (let attempt = 0; attempt < 10; attempt += 1)
      assert.equal((await poll(service, code.device_code)).status, 400);
    const limited = await service.fetch("/api/auth/device/token", {
      method: "POST",
      ...json({ grant_type: DEVICE_GRANT, device_code: code.device_code, client_id: CLIENT_ID }),
    });
    assert.equal(limited.status, 429);
    assert.ok(Number(limited.headers.get("x-retry-after")) > 0);
  });

  test("短码被一个账号认领后，其他账号不能批准", async () => {
    service = await startService();
    const d1 = await service.d1();
    const owner = await createTestAccount(d1);
    const other = await createTestAccount(d1);
    const code = (await (await requestCode(service)).json()) as DeviceCode;
    await review(service, owner, code.user_code);
    assert.equal((await decide(service, other, "approve", code.user_code)).status, 403);
    assert.equal((await poll(service, code.device_code)).body.error, "authorization_pending");
  });
});
