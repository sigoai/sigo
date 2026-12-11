import { GrantRefused } from "@sigo/accounts/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { type DeviceSigner, type EnvironmentReply } from "./connection.ts";
import { AccessRefused, ApprovalPending, joinEnvironment } from "./join.ts";

// Join environment (ADR-0002): a Trusted device connects with its own key via /api/connect; an untrusted device gets a one-time grant signed via Relay
// and redeems it inside the encrypted tunnel with a possession proof for the `grant` purpose. The environment stub replies per Host daemon's HTTP contract.

const CHALLENGE = "c".repeat(43);
const device: DeviceSigner = {
  key: { kty: "EC", crv: "P-256", x: "x".repeat(43), y: "y".repeat(43) },
  sign: async () => new Uint8Array(64),
};

function reply(status: number, body: unknown): EnvironmentReply {
  return {
    status,
    async *chunks() {
      yield new TextEncoder().encode(JSON.stringify(body));
    },
    discard: async () => undefined,
  };
}

function fakeEnvironment(answers: { connect: number; grant?: [number, unknown] }) {
  const calls: { path: string; body: Record<string, unknown> }[] = [];
  return {
    calls,
    post: async (path: string, body: object) => {
      calls.push({ path, body: body as Record<string, unknown> });
      if (path === "/api/challenge") return reply(200, { challenge: CHALLENGE });
      if (path === "/api/connect")
        return reply(answers.connect, answers.connect === 200 ? { connected: true } : {});
      if (path === "/api/grant" && answers.grant) return reply(...answers.grant);
      return reply(404, { error: "not_found" });
    },
  };
}

const signal = new AbortController().signal;
const PIN = "p".repeat(43);
// Fixed nonce (32 bytes of 0x07); expected commitment and verification code were independently computed via Python hashlib per contract.
const NONCE = "BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc";
const COMMITMENT = "fZVxZs-hEgB6ZWqI08SShsuSfggHLa6WmHol2nO-WK4";

beforeEach(() => {
  vi.spyOn(crypto, "getRandomValues").mockImplementation((array) => {
    if (array instanceof Uint8Array) array.fill(7);
    return array;
  });
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("joinEnvironment", () => {
  test("已受信设备直接连接，不申请 grant", async () => {
    const environment = fakeEnvironment({ connect: 200 });
    let granted = 0;
    await joinEnvironment(environment.post, device, async () => (granted++, "g"), signal);
    expect(granted).toBe(0);
    expect(environment.calls.map(({ path }) => path)).toEqual(["/api/challenge", "/api/connect"]);
    expect(environment.calls[0]?.body).toEqual({ purpose: "connect" });
  });

  test("新设备首次打开：连接被拒后为本设备公钥申请 grant，连同 grant 用途的证明兑换", async () => {
    const environment = fakeEnvironment({ connect: 401, grant: [200, { trusted: true }] });
    const requested: unknown[] = [];
    await joinEnvironment(
      environment.post,
      device,
      async (key) => (requested.push(key), "the-grant"),
      signal,
      { name: "iPhone 17 Pro", kind: "phone" },
    );
    expect(requested).toEqual([device.key]);
    expect(environment.calls.map(({ path }) => path)).toEqual([
      "/api/challenge",
      "/api/connect",
      "/api/challenge",
      "/api/grant",
    ]);
    // Submit commitment before requesting the grant challenge, then reveal the nonce when redeeming.
    expect(environment.calls[2]?.body).toEqual({ purpose: "grant", commitment: COMMITMENT });
    expect(environment.calls[3]?.body).toMatchObject({
      grant: "the-grant",
      nonce: NONCE,
      device: { name: "iPhone 17 Pro", kind: "phone" },
      challenge: CHALLENGE,
      key: device.key,
    });
  });

  test("账号服务不肯代签：这台电脑不在账号里", async () => {
    const environment = fakeEnvironment({ connect: 401 });
    const refused = joinEnvironment(
      environment.post,
      device,
      () => Promise.reject(new GrantRefused()),
      signal,
    );
    await expect(refused).rejects.toBeInstanceOf(AccessRefused);
    await expect(refused).rejects.toMatchObject({ reason: "not_in_account" });
  });

  test("环境拒绝 grant：区分设备被撤销与 grant 无效", async () => {
    for (const [code, reason] of [
      ["device_revoked", "device_revoked"],
      ["invalid_grant", "grant_rejected"],
    ] as const) {
      const environment = fakeEnvironment({ connect: 401, grant: [403, { error: code }] });
      await expect(
        joinEnvironment(environment.post, device, async () => "g", signal),
      ).rejects.toMatchObject({ reason });
    }
  });

  test("电脑开了「新设备需批准」：grant 回 202，本机用 pin、设备公钥、签过的挑战和自己的随机数算核对码", async () => {
    const expiresAt = 1_800_000_000_000;
    const environment = fakeEnvironment({
      connect: 401,
      // Even if the environment returns a code in the body, it must not be used (MITM protection); intentionally supply a wrong one here.
      grant: [202, { pending: { expiresAt }, code: "AAAA-AAAA" }],
    });
    const joined = joinEnvironment(environment.post, device, async () => "g", signal, undefined, {
      pin: async () => PIN,
    });
    await expect(joined).rejects.toBeInstanceOf(ApprovalPending);
    await expect(joined).rejects.toMatchObject({ waiting: { code: "YBQF-4W74", expiresAt } });
  });
});
