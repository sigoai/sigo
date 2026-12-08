import {
  AccountSessionExpired,
  GrantRefused,
  ServiceDiscoveryUnavailable,
} from "@sigo/accounts/client";
import { describe, expect, test } from "vitest";
import { ZodError } from "zod";

import type { DesktopWorkbench } from "./desktop-workbench.ts";
import { hostRelayAccount, readDesktopService } from "./host-relay-account.ts";

// Desktop renderer opens other computers through Web's Relay client (SIGO-167): account material is
// brokered by the main process over IPC. IPC responses are external input, so invalid shapes fail; when
// the main process reports signed-out or refuses to sign, map to the same error types as the browser so
// the connection flow treats it as "computer not in Account".

const COMPUTER = "0a9b8c7d-6e5f-4a3b-8c2d-1e0f9a8b7c6d";
const KEY = { kty: "EC", crv: "P-256", x: "x", y: "y" } as const;

function bridge(replies: {
  origin?: unknown;
  environments?: unknown;
  credential?: unknown;
  grant?: unknown;
  deviceName?: unknown;
}) {
  return {
    deviceName: replies.deviceName,
    environments: async () => replies.environments,
    relay: {
      origin: async () => replies.origin,
      credential: async () => replies.credential,
      grant: async () => replies.grant,
    },
  } as unknown as DesktopWorkbench;
}

describe("hostRelayAccount", () => {
  test("relay origin: uses the Relay origin the main process discovered; null or malformed means discovery is unavailable", async () => {
    await expect(
      hostRelayAccount(bridge({ origin: "https://relay.example.com" })).relay(),
    ).resolves.toEqual(new URL("https://relay.example.com"));
    for (const origin of [null, "https://relay.example.com/path", "javascript:alert(1)", 42])
      await expect(hostRelayAccount(bridge({ origin })).relay()).rejects.toBeInstanceOf(
        ServiceDiscoveryUnavailable,
      );
  });

  test("账号 JWT：主进程给字符串就用，给 null（未登录）抛会话失效，形状不对抛错", async () => {
    await expect(hostRelayAccount(bridge({ credential: "a.b.c" })).token()).resolves.toBe("a.b.c");
    await expect(hostRelayAccount(bridge({ credential: null })).token()).rejects.toBeInstanceOf(
      AccountSessionExpired,
    );
    await expect(hostRelayAccount(bridge({ credential: 42 })).token()).rejects.toBeInstanceOf(
      ZodError,
    );
  });

  test("grant：`{grant}` 原样返回，`{refused}` 转成 GrantRefused，形状不对抛错", async () => {
    await expect(
      hostRelayAccount(bridge({ grant: { grant: "g-1" } })).grant(COMPUTER, KEY),
    ).resolves.toBe("g-1");
    await expect(
      hostRelayAccount(bridge({ grant: { refused: "not_in_account" } })).grant(COMPUTER, KEY),
    ).rejects.toBeInstanceOf(GrantRefused);
    await expect(
      hostRelayAccount(bridge({ grant: { token: "g-1" } })).grant(COMPUTER, KEY),
    ).rejects.toBeInstanceOf(ZodError);
  });

  test("我的电脑：读主进程给的列表；未登录（undefined）抛会话失效", async () => {
    const listed = {
      quota: 3,
      environments: [
        {
          id: COMPUTER,
          name: "vps-tokyo",
          publicKey: "A".repeat(87),
          linkedAt: 1,
          online: true,
          latencyMs: null,
          lastSeenAt: null,
          self: false,
        },
      ],
    };
    const environments = await hostRelayAccount(bridge({ environments: listed })).environments();
    expect(environments.map(({ id, name }) => ({ id, name }))).toEqual([
      { id: COMPUTER, name: "vps-tokyo" },
    ]);
    await expect(
      hostRelayAccount(bridge({ environments: undefined })).environments(),
    ).rejects.toBeInstanceOf(AccountSessionExpired);
  });

  test("reports computer device label and falls back to Sigo Desktop when deviceName is missing", () => {
    expect(hostRelayAccount(bridge({ deviceName: "leen-mbp" })).label()).toEqual({
      name: "leen-mbp",
      kind: "computer",
    });
    expect(hostRelayAccount(bridge({})).label()).toEqual({
      name: "Sigo Desktop",
      kind: "computer",
    });
  });
});

describe("readDesktopService", () => {
  test("主进程给的账号服务 origin 校验后使用；缺省或不合法为 undefined", () => {
    expect(
      readDesktopService({ service: "https://sigo.example.com" } as DesktopWorkbench)?.href,
    ).toBe("https://sigo.example.com/");
    expect(
      readDesktopService({ service: undefined } as unknown as DesktopWorkbench),
    ).toBeUndefined();
    expect(
      readDesktopService({ service: "javascript:alert(1)" } as DesktopWorkbench),
    ).toBeUndefined();
  });
});
