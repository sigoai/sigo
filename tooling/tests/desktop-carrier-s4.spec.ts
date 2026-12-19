import { expect, test, type Page } from "@playwright/test";
import { z } from "zod";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import type { TestService } from "../../apps/server/test/service.ts";
import {
  BotsService,
  decodeOpenHeader,
  encodeMessageFrame,
  encodeTrailerFrame,
  ModelAccessService,
  StatusCode,
} from "../../packages/daemon-protocol/src/index.ts";
import {
  AccountTokenStatus,
  decodeWebToNativeBase64,
  encodeNativeToWebBase64,
  SensitiveActionErrorCode,
  type NativeToWebInit,
  type WebToNative,
} from "../../packages/desktop-bridge/src/index.ts";
import { startAccountSite } from "./account-fixture.ts";
import { cleanUp } from "./core-fixture.ts";

// S4 browser fake-bridge verification (ADR-0087 §5, SIGO-1060):
// Verifies `createDesktopHostCarrierOpener` and `OwnerAccessActionRequest` against real `apps/web`
// in Chromium while proving plain browser mode remains unchanged.

async function mintAccountJwt(service: TestService, sessionToken: string): Promise<string> {
  const response = await service.fetch("/api/auth/token", {
    headers: { Authorization: `Bearer ${sessionToken}`, Origin: "https://web.test" },
  });
  expect(response.status).toBe(200);
  return z.object({ token: z.string() }).parse(await response.json()).token;
}

async function installS4Bridge(
  page: Page,
  serviceOrigin: string,
  onMessage: (
    message: WebToNative,
    deliver: (reply: NativeToWebInit) => Promise<void>,
  ) => void | Promise<void>,
) {
  const received: WebToNative[] = [];
  const deliver = async (message: NativeToWebInit) => {
    const encoded = encodeNativeToWebBase64(message);
    await page.evaluate((b64) => {
      const win = window as unknown as { __sigoS4CarrierDeliver?: (payload: string) => void };
      win.__sigoS4CarrierDeliver?.(b64);
    }, encoded);
  };

  await page.exposeFunction("__sigoS4CarrierSend", async (encoded: string) => {
    const decoded = decodeWebToNativeBase64(encoded);
    received.push(decoded);
    await onMessage(decoded, deliver);
  });

  await page.addInitScript((origin: string) => {
    if (window !== window.top) return;
    const listeners = new Set<(bytes: Uint8Array) => void>();
    const toBase64 = (bytes: Uint8Array) => {
      let binary = "";
      for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i] ?? 0);
      return btoa(binary);
    };
    const fromBase64 = (b64: string) => {
      const binary = atob(b64);
      const out = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
      return out;
    };
    const win = window as unknown as Record<string, unknown>;
    win.__sigoS4CarrierDeliver = (b64: string) => {
      const bytes = fromBase64(b64);
      for (const listener of listeners) listener(bytes);
    };
    Object.defineProperty(window, "sigoDesktopBridge", {
      value: Object.freeze({
        host: "desktop",
        serviceOrigin: origin,
        send(bytes: Uint8Array) {
          const fn = win.__sigoS4CarrierSend as ((payload: string) => Promise<void>) | undefined;
          if (fn) void fn(toBase64(bytes));
        },
        subscribe(listener: (bytes: Uint8Array) => void) {
          listeners.add(listener);
          return () => {
            listeners.delete(listener);
          };
        },
      }),
      configurable: false,
      enumerable: false,
      writable: false,
    });
  }, serviceOrigin);

  return { received, deliver };
}

test.describe("S4 browser fake-bridge Environment carrier", () => {
  test("routes Models RPC over fake carrier and OwnerAccess over typed bridge while browser mode stays unchanged", async ({
    browser,
  }) => {
    test.setTimeout(90_000);
    const site = await startAccountSite();
    const desktopCtx = await browser.newContext();
    const browserCtx = await browser.newContext();
    try {
      const account = await createTestAccount(await site.service.d1(), {
        name: "Ada Lovelace",
        email: "ada@sigo.test",
      });
      const jwt = await mintAccountJwt(site.service, account.sessionToken);
      const deviceId = "b".repeat(64);
      const carrierMethods: string[] = [];
      const ownerActions: string[] = [];
      const wsDialed: string[] = [];

      const page = await desktopCtx.newPage();
      page.on("websocket", (ws) => wsDialed.push(ws.url()));

      await installS4Bridge(page, site.service.origin.origin, async (msg, deliver) => {
        if (msg.payload.case === "requestAccountToken") {
          await deliver({
            requestId: msg.requestId,
            payload: {
              case: "accountToken",
              value: {
                status: AccountTokenStatus.AUTHENTICATED,
                serviceOrigin: site.service.origin.origin,
                token: jwt,
                expiresAtMs: BigInt(Date.now() + 15 * 60_000),
                accountId: account.accountId,
              },
            },
          });
        } else if (msg.payload.case === "carrierOpenStream") {
          const { streamId, openHeader } = msg.payload.value;
          const header = decodeOpenHeader(openHeader);
          carrierMethods.push(header.method);
          await deliver({
            requestId: "",
            payload: { case: "carrierStreamOpened", value: { streamId } },
          });
          if (header.method === ModelAccessService.method.getOverview.path) {
            await deliver({
              requestId: "",
              payload: {
                case: "carrierStreamData",
                value: {
                  streamId,
                  data: encodeMessageFrame(ModelAccessService.method.getOverview.output, {
                    credentials: [],
                    subscriptions: [],
                    defaultModelId: "",
                  }),
                },
              },
            });
          } else if (header.method === BotsService.method.listBots.path) {
            await deliver({
              requestId: "",
              payload: {
                case: "carrierStreamData",
                value: {
                  streamId,
                  data: encodeMessageFrame(BotsService.method.listBots.output, { bots: [] }),
                },
              },
            });
          }
          await deliver({
            requestId: "",
            payload: {
              case: "carrierStreamData",
              value: {
                streamId,
                data: encodeTrailerFrame({
                  status: StatusCode.OK,
                  domainCode: "",
                  message: "",
                  details: {},
                }),
              },
            },
          });
          await deliver({
            requestId: "",
            payload: { case: "carrierStreamClosed", value: { streamId } },
          });
        } else if (msg.payload.case === "ownerAccessAction") {
          const actionCase = msg.payload.value.action.case ?? "none";
          ownerActions.push(actionCase);
          if (actionCase === "listOwnerDevices") {
            await deliver({
              requestId: msg.requestId,
              payload: {
                case: "ownerAccessAction",
                value: {
                  outcome: {
                    case: "payloadJson",
                    value: new TextEncoder().encode(
                      JSON.stringify({
                        policy: "approve",
                        approvals: [
                          {
                            deviceId,
                            name: "iPad Pro",
                            kind: "tablet",
                            code: "WXYZ-2345",
                            expiresAt: Date.now() + 300_000,
                          },
                        ],
                        devices: [],
                        revoked: [],
                      }),
                    ),
                  },
                },
              },
            });
          } else {
            await deliver({
              requestId: msg.requestId,
              payload: {
                case: "ownerAccessAction",
                value: {
                  outcome: {
                    case: "error",
                    value: {
                      code: SensitiveActionErrorCode.CANCELLED,
                      message: "Action cancelled by user.",
                      httpStatus: 0,
                    },
                  },
                },
              },
            });
          }
        }
      });

      // 1. Models settings routes through fake carrier with zero WebSockets.
      await page.goto(`${site.entry}&settings=models`, { waitUntil: "domcontentloaded" });
      await expect(page.locator('[data-slot="models-settings-page"]')).toBeVisible({
        timeout: 15_000,
      });
      await expect
        .poll(() => carrierMethods.includes(ModelAccessService.method.getOverview.path), {
          timeout: 10_000,
        })
        .toBe(true);
      expect(wsDialed).toEqual([]);

      // 2. Account & Devices routes OwnerAccess via typed bridge (never raw carrier) and surfaces cancel.
      await page.goto(`${site.entry}&settings=account`, { waitUntil: "domcontentloaded" });
      await expect(page.getByText("iPad Pro requests access")).toBeVisible({ timeout: 15_000 });
      await expect(page.getByText("WXYZ-2345")).toBeVisible();
      await page.getByRole("button", { name: "Approve", exact: true }).click();
      await expect
        .poll(() => ownerActions.includes("approveOwnerDevice"), { timeout: 10_000 })
        .toBe(true);
      expect(carrierMethods.some((m) => m.includes("OwnerAccessService"))).toBe(false);

      // 3. Plain browser mode (no sigoDesktopBridge) stays completely unchanged.
      const normalPage = await browserCtx.newPage();
      await normalPage.goto(site.entry, { waitUntil: "domcontentloaded" });
      await expect(normalPage.getByRole("button", { name: "Continue with GitHub" })).toBeVisible({
        timeout: 15_000,
      });
    } finally {
      await cleanUp(
        () => desktopCtx.close(),
        () => browserCtx.close(),
        () => site.dispose(),
      );
    }
  });
});
