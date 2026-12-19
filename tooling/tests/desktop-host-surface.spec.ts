import { expect, test, type Page } from "@playwright/test";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import type { TestService } from "../../apps/server/test/service.ts";
import {
  createdPersonalAccessTokenSchema,
  personalAccessTokenListSchema,
} from "../../contexts/accounts/src/contract.ts";
import { CREATE_TASK_MUTATION } from "../../contexts/tasks/src/contract.ts";
import {
  workspaceSchema,
  workspaceSyncRpcBasePath,
} from "../../contexts/workspaces/src/contract.ts";
import {
  AccountTokenStatus,
  decodeWebToNativeBase64,
  DensityPreference,
  encodeNativeToWebBase64,
  SensitiveActionErrorCode,
  ThemePreference,
  type NativeToWebInit,
  type WebToNative,
} from "../../packages/desktop-bridge/src/index.ts";
import { startAccountSite } from "./account-fixture.ts";

// S4 seam Playwright tests for `apps/web` `host: "desktop"` mode (ADR-0087 §5, SIGO-1044):
// runs the built SPA against a real local Miniflare `apps/server` (with SIGO-1042 credential
// classes) using a fake native bridge speaking real `sigo.desktop_bridge.v1` protobuf wire bytes.

const TOKEN_PATTERN = /^sigo_pat_[A-Za-z0-9]{36}$/;

async function mintAccountJwt(service: TestService, sessionToken: string): Promise<string> {
  const response = await service.fetch("/api/auth/token", {
    headers: {
      Authorization: `Bearer ${sessionToken}`,
      Origin: "https://web.test",
    },
  });
  expect(response.status).toBe(200);
  const body = (await response.json()) as { token?: string };
  expect(typeof body.token).toBe("string");
  return body.token ?? "";
}

async function seedWorkspaceWithTask(
  service: TestService,
  sessionToken: string,
  workspaceName: string,
  taskTitle: string,
) {
  const headers = {
    Authorization: `Bearer ${sessionToken}`,
    "Content-Type": "application/json",
  };
  const createdWsRes = await service.fetch("/v1/workspaces", {
    method: "POST",
    headers,
    body: JSON.stringify({ name: workspaceName, key: "DSK", color: "tile-1" }),
  });
  expect(createdWsRes.status).toBe(201);
  const workspace = workspaceSchema.parse(await createdWsRes.json());

  const mutateRes = await service.fetch(`${workspaceSyncRpcBasePath(workspace.id)}/mutate`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      json: {
        mutationId: crypto.randomUUID(),
        type: CREATE_TASK_MUTATION,
        payload: { id: crypto.randomUUID(), title: taskTitle },
      },
    }),
  });
  expect(mutateRes.status).toBe(200);
  return workspace;
}

interface InstalledFakeBridge {
  readonly received: WebToNative[];
  deliver(message: NativeToWebInit): Promise<void>;
  readTokenStorageAudit(): Promise<string[]>;
}

async function installFakeDesktopBridge(
  page: Page,
  serviceOrigin: string,
  onMessage: (
    message: WebToNative,
    deliver: (reply: NativeToWebInit) => Promise<void>,
  ) => void | Promise<void>,
): Promise<InstalledFakeBridge> {
  const received: WebToNative[] = [];

  const deliver = async (message: NativeToWebInit) => {
    const encoded = encodeNativeToWebBase64(message);
    await page.evaluate((b64) => {
      const target = window as unknown as { __sigoS4Deliver?: (payload: string) => void };
      target.__sigoS4Deliver?.(b64);
    }, encoded);
  };

  await page.exposeFunction("__sigoS4ToNative", async (encoded: string) => {
    const decoded = decodeWebToNativeBase64(encoded);
    received.push(decoded);
    await onMessage(decoded, deliver);
  });

  await page.addInitScript((origin: string) => {
    // Mirror WKUserScript(forMainFrameOnly: true): never install the desktop bridge in subframes.
    if (window !== window.top) return;
    const tokenStorageTouches: string[] = [];
    const recordTouch = (op: string, key: string) => {
      if (key.startsWith("sigo-account:")) tokenStorageTouches.push(`${op}:${key}`);
    };
    const origGet = Storage.prototype.getItem;
    const origSet = Storage.prototype.setItem;
    const origRemove = Storage.prototype.removeItem;
    Storage.prototype.getItem = function getItem(key: string) {
      if (this === window.localStorage) recordTouch("get", key);
      return origGet.call(this, key);
    };
    Storage.prototype.setItem = function setItem(key: string, value: string) {
      if (this === window.localStorage) recordTouch("set", key);
      return origSet.call(this, key, value);
    };
    Storage.prototype.removeItem = function removeItem(key: string) {
      if (this === window.localStorage) recordTouch("remove", key);
      return origRemove.call(this, key);
    };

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
    win.__sigoS4TokenStorageAudit = () => [...tokenStorageTouches];
    win.__sigoS4Deliver = (b64: string) => {
      const bytes = fromBase64(b64);
      for (const listener of listeners) listener(bytes);
    };
    Object.defineProperty(window, "sigoDesktopBridge", {
      value: Object.freeze({
        host: "desktop",
        serviceOrigin: origin,
        send(bytes: Uint8Array) {
          const fn = win.__sigoS4ToNative as ((payload: string) => Promise<void>) | undefined;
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
      writable: false,
    });
  }, serviceOrigin);

  return {
    received,
    deliver,
    readTokenStorageAudit: () =>
      page.evaluate(() => {
        const win = window as unknown as { __sigoS4TokenStorageAudit?: () => string[] };
        return win.__sigoS4TokenStorageAudit?.() ?? [];
      }),
  };
}

test.use({ trace: "off", screenshot: "off", video: "off" });
test.setTimeout(90_000);

test("host: desktop never touches token localStorage, never shows Web login, and transitions seamlessly when native signs in", async ({
  page,
}) => {
  const site = await startAccountSite();
  try {
    const account = await createTestAccount(await site.service.d1(), { name: "Ada Desktop" });
    let signedIn = false;

    const bridge = await installFakeDesktopBridge(
      page,
      site.service.origin.origin,
      async (msg, deliver) => {
        if (msg.payload.case === "requestAccountToken") {
          if (!signedIn) {
            await deliver({
              requestId: msg.requestId,
              payload: {
                case: "accountToken",
                value: {
                  status: AccountTokenStatus.SIGNED_OUT,
                  serviceOrigin: site.service.origin.origin,
                  token: "",
                  expiresAtMs: 0n,
                  accountId: "",
                },
              },
            });
            return;
          }
          const jwt = await mintAccountJwt(site.service, account.sessionToken);
          await deliver({
            requestId: msg.requestId,
            payload: {
              case: "accountToken",
              value: {
                status: AccountTokenStatus.AUTHENTICATED,
                serviceOrigin: site.service.origin.origin,
                token: jwt,
                expiresAtMs: BigInt(Date.now() + 900_000),
                accountId: account.accountId,
              },
            },
          });
        }
      },
    );

    // Visiting /login in host: desktop redirects away and requests native sign-in.
    await page.goto(
      `${site.webOrigin}/login?service=${encodeURIComponent(site.service.origin.origin)}`,
      {
        waitUntil: "domcontentloaded",
      },
    );
    await expect(page.locator('[data-slot="desktop-host-auth-pending"]')).toBeVisible();
    expect(new URL(page.url()).pathname).toBe("/");
    await expect(page.getByRole("button", { name: /GitHub|Google|Apple/i })).toHaveCount(0);
    await expect
      .poll(() => bridge.received.some((msg) => msg.payload.case === "requestNativeSignIn"))
      .toBe(true);
    expect(await bridge.readTokenStorageAudit()).toEqual([]);

    // Native completes sign-in and pushes Account JWT over the bridge; Web loads automatically.
    signedIn = true;
    const jwt = await mintAccountJwt(site.service, account.sessionToken);
    await bridge.deliver({
      requestId: "",
      payload: {
        case: "accountToken",
        value: {
          status: AccountTokenStatus.AUTHENTICATED,
          serviceOrigin: site.service.origin.origin,
          token: jwt,
          expiresAtMs: BigInt(Date.now() + 900_000),
          accountId: account.accountId,
        },
      },
    });

    await expect(page.getByRole("heading", { name: "My computers" })).toBeVisible();
    expect(await bridge.readTokenStorageAudit()).toEqual([]);
  } finally {
    await site.dispose();
  }
});

test("host: desktop loads Workspace list & Task data with bridged JWT and refreshes JWT seamlessly before expiry", async ({
  page,
}) => {
  const site = await startAccountSite();
  try {
    const account = await createTestAccount(await site.service.d1(), { name: "Grace Hopper" });
    const workspace = await seedWorkspaceWithTask(
      site.service,
      account.sessionToken,
      "Desktop Bridge WS",
      "Verify proactive JWT renewal",
    );

    let mintedCount = 0;
    const bridge = await installFakeDesktopBridge(
      page,
      site.service.origin.origin,
      async (msg, deliver) => {
        if (msg.payload.case === "requestAccountToken") {
          mintedCount += 1;
          const jwt = await mintAccountJwt(site.service, account.sessionToken);
          // First token advertises a short 2.5s TTL so proactive refresh triggers (~1.5s) before expiry.
          const ttlMs = mintedCount === 1 ? 2_500 : 900_000;
          await deliver({
            requestId: msg.requestId,
            payload: {
              case: "accountToken",
              value: {
                status: AccountTokenStatus.AUTHENTICATED,
                serviceOrigin: site.service.origin.origin,
                token: jwt,
                expiresAtMs: BigInt(Date.now() + ttlMs),
                accountId: account.accountId,
              },
            },
          });
        }
      },
    );

    await page.goto(`${site.entry}&workspaces=${encodeURIComponent(workspace.id)}`, {
      waitUntil: "domcontentloaded",
    });

    await expect(page.getByRole("button", { name: /Desktop Bridge WS/ })).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByText("Verify proactive JWT renewal")).toBeVisible({ timeout: 20_000 });

    // Wait for proactive background refresh before the 2.5s TTL expires.
    await expect
      .poll(() =>
        bridge.received.some(
          (msg) => msg.payload.case === "requestAccountToken" && msg.payload.value.forceRefresh,
        ),
      )
      .toBe(true);
    expect(mintedCount).toBeGreaterThanOrEqual(2);

    // Workspace and Task remain rendered without interruption or login redirect.
    await expect(page.getByText("Verify proactive JWT renewal")).toBeVisible();
    expect(new URL(page.url()).pathname).toBe("/");
    expect(await bridge.readTokenStorageAudit()).toEqual([]);
  } finally {
    await site.dispose();
  }
});

test("host: desktop creates PAT via native confirmation while direct JWT create returns 403", async ({
  page,
}) => {
  const site = await startAccountSite();
  try {
    const account = await createTestAccount(await site.service.d1(), { name: "Alan Turing" });
    const jwt = await mintAccountJwt(site.service, account.sessionToken);
    let nativeConfirmedPatCreate = false;

    const bridge = await installFakeDesktopBridge(
      page,
      site.service.origin.origin,
      async (msg, deliver) => {
        if (msg.payload.case === "requestAccountToken") {
          await deliver({
            requestId: msg.requestId,
            payload: {
              case: "accountToken",
              value: {
                status: AccountTokenStatus.AUTHENTICATED,
                serviceOrigin: site.service.origin.origin,
                token: jwt,
                expiresAtMs: BigInt(Date.now() + 900_000),
                accountId: account.accountId,
              },
            },
          });
          return;
        }
        if (
          msg.payload.case === "sensitiveAccountAction" &&
          msg.payload.value.action.case === "createPersonalAccessToken"
        ) {
          nativeConfirmedPatCreate = true;
          const intent = msg.payload.value.action.value;
          // Native host confirms and calls real Service with the interactive session bearer.
          const res = await site.service.fetch("/api/auth/personal-access-token/create", {
            method: "POST",
            headers: {
              Authorization: `Bearer ${account.sessionToken}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              name: intent.name,
              expiresInDays: intent.expiresInDays ?? null,
            }),
          });
          if (!res.ok) {
            await deliver({
              requestId: msg.requestId,
              payload: {
                case: "sensitiveAccountAction",
                value: {
                  outcome: {
                    case: "error",
                    value: {
                      code: SensitiveActionErrorCode.SERVICE_ERROR,
                      message: `HTTP ${res.status}`,
                      httpStatus: res.status,
                    },
                  },
                },
              },
            });
            return;
          }
          const created = createdPersonalAccessTokenSchema.parse(await res.json());
          await deliver({
            requestId: msg.requestId,
            payload: {
              case: "sensitiveAccountAction",
              value: {
                outcome: {
                  case: "createdPersonalAccessToken",
                  value: {
                    id: created.id,
                    name: created.name,
                    displayPrefix: created.displayPrefix,
                    ...(created.expiresAt !== null && { expiresAtMs: BigInt(created.expiresAt) }),
                    createdAtMs: BigInt(created.createdAt),
                    token: created.token,
                  },
                },
              },
            },
          });
        }
      },
    );

    await page.goto(`${site.entry}&settings=tokens`, { waitUntil: "domcontentloaded" });
    await expect(
      page.getByRole("heading", { name: "No Personal access tokens yet" }),
    ).toBeVisible();

    // Direct page fetch to PAT create with the Account JWT must be refused with 403.
    const directCreateStatus = await page.evaluate(
      async ({ origin, token }) => {
        const res = await fetch(`${origin}/api/auth/personal-access-token/create`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ name: "Direct JWT Attempt", expiresInDays: 90 }),
        });
        return res.status;
      },
      { origin: site.service.origin.origin, token: jwt },
    );
    expect(directCreateStatus).toBe(403);

    // Creating a PAT through the UI routes via native confirmation over sigo.desktop_bridge.v1.
    await page.getByRole("button", { name: "Create token" }).click();
    const createDialog = page.getByRole("dialog", { name: "Create Personal access token" });
    await createDialog.getByLabel("Name").fill("Desktop Native PAT");
    await createDialog.getByRole("button", { name: "Create token" }).click();

    const createdDialog = page.getByRole("dialog", { name: "Copy your new token" });
    await expect(createdDialog).toBeVisible();
    const createdToken =
      (await createdDialog.getByLabel("Personal access token").textContent()) ?? "";
    expect(TOKEN_PATTERN.test(createdToken)).toBe(true);
    expect(nativeConfirmedPatCreate).toBe(true);

    await createdDialog.getByRole("button", { name: "Done" }).click();
    const list = page.getByRole("list", { name: "Personal access tokens" });
    await expect(list.getByRole("listitem")).toHaveCount(1);
    await expect(list).toContainText("Desktop Native PAT");

    // Verify sandboxed Explainer iframe (`sandbox="allow-scripts"`, opaque origin) cannot reach the desktop bridge.
    await page.evaluate(() => {
      const iframe = document.createElement("iframe");
      iframe.id = "sigo-explainer-sandbox-probe";
      iframe.setAttribute("sandbox", "allow-scripts");
      iframe.srcdoc = "<!doctype html><body>explainer</body>";
      document.body.appendChild(iframe);
    });
    const sandboxHandle = await page.locator("#sigo-explainer-sandbox-probe").elementHandle();
    const sandboxFrame = await sandboxHandle?.contentFrame();
    expect(sandboxFrame).toBeTruthy();
    const iframeCheck = await sandboxFrame!.evaluate(() => {
      const ownBridge = "sigoDesktopBridge" in window;
      let parentBlocked = false;
      try {
        void (window.parent as unknown as { sigoDesktopBridge?: unknown }).sigoDesktopBridge;
      } catch {
        parentBlocked = true;
      }
      return { origin: window.origin, ownBridge, parentBlocked };
    });
    expect(iframeCheck).toEqual({ origin: "null", ownBridge: false, parentBlocked: true });
    await page.evaluate(() => document.getElementById("sigo-explainer-sandbox-probe")?.remove());

    // Revoking via bridged JWT works and leaves the Service with 0 PATs.
    await list.getByRole("button", { name: "Revoke Desktop Native PAT" }).click();
    await page
      .getByRole("alertdialog", { name: "Revoke Desktop Native PAT?" })
      .getByRole("button", { name: "Revoke token" })
      .click();
    await expect(
      page.getByRole("heading", { name: "No Personal access tokens yet" }),
    ).toBeVisible();
    const listed = personalAccessTokenListSchema.parse(
      await (
        await site.service.fetch("/api/auth/personal-access-token/list", {
          headers: { Authorization: `Bearer ${account.sessionToken}` },
        })
      ).json(),
    );
    expect(listed.tokens).toEqual([]);
    expect(await bridge.readTokenStorageAudit()).toEqual([]);
  } finally {
    await site.dispose();
  }
});

test("host: desktop hides Web chrome, preserves mounted tab pool across switches, syncs preferences, and restores caret", async ({
  page,
}) => {
  const site = await startAccountSite();
  try {
    const account = await createTestAccount(await site.service.d1(), { name: "Margaret Hamilton" });
    const workspace = await seedWorkspaceWithTask(
      site.service,
      account.sessionToken,
      "Desktop Pool WS",
      "Keep draft alive across tabs",
    );
    const jwt = await mintAccountJwt(site.service, account.sessionToken);

    const bridge = await installFakeDesktopBridge(
      page,
      site.service.origin.origin,
      async (msg, deliver) => {
        if (msg.payload.case === "requestAccountToken") {
          await deliver({
            requestId: msg.requestId,
            payload: {
              case: "accountToken",
              value: {
                status: AccountTokenStatus.AUTHENTICATED,
                serviceOrigin: site.service.origin.origin,
                token: jwt,
                expiresAtMs: BigInt(Date.now() + 900_000),
                accountId: account.accountId,
              },
            },
          });
        }
      },
    );

    await page.goto(`${site.entry}&workspaces=${encodeURIComponent(workspace.id)}`, {
      waitUntil: "domcontentloaded",
    });

    await expect(page.getByText("Keep draft alive across tabs")).toBeVisible({ timeout: 20_000 });
    await expect
      .poll(() => bridge.received.some((msg) => msg.payload.case === "webSurfaceReady"))
      .toBe(true);

    // Web AccountHeader sign-out button must not appear in desktop host mode.
    await expect(page.getByRole("button", { name: "Sign out" })).toHaveCount(0);

    // Pressing Meta+K must NOT open a Web Command palette (native NSH owns the single palette).
    await page.keyboard.press("Meta+k");
    await expect(page.getByRole("dialog", { name: "Command palette" })).toHaveCount(0);

    // SyncPreferences from native applies Light theme, Compact density, and reduced motion.
    await bridge.deliver({
      requestId: "",
      payload: {
        case: "syncPreferences",
        value: {
          theme: ThemePreference.LIGHT,
          density: DensityPreference.COMPACT,
          reducedMotion: true,
        },
      },
    });
    await expect
      .poll(() =>
        page.evaluate(() => ({
          dark: document.documentElement.classList.contains("dark"),
          density: document.documentElement.dataset.density ?? null,
          reduced: document.documentElement.dataset.reducedMotion ?? null,
        })),
      )
      .toEqual({ dark: false, density: "compact", reduced: "true" });

    // NavigateWebSurface mounts a second tab (Appearance) while keeping the first tab mounted.
    await bridge.deliver({
      requestId: "",
      payload: {
        case: "navigateWebSurface",
        value: {
          tabId: "tab-ws",
          route: `/?workspaces=${encodeURIComponent(workspace.id)}`,
          activate: true,
          peek: false,
        },
      },
    });
    await bridge.deliver({
      requestId: "",
      payload: {
        case: "navigateWebSurface",
        value: {
          tabId: "tab-appearance",
          route: "/?settings=appearance",
          activate: true,
          peek: false,
        },
      },
    });

    await expect(page.getByRole("heading", { name: "Appearance" })).toBeVisible();
    await expect(page.locator('[data-slot="desktop-web-tab"]')).toHaveCount(3);

    // Changing theme in Web Appearance settings emits UpdatePreferencesIntent back to native.
    await page.getByRole("radio", { name: "Dark" }).click();
    await expect
      .poll(() =>
        bridge.received.some(
          (msg) =>
            msg.payload.case === "updatePreferences" &&
            msg.payload.value.theme === ThemePreference.DARK,
        ),
      )
      .toBe(true);

    // Switching back to tab-ws keeps it mounted without remounting; CloseWebTab evicts tab-appearance.
    await bridge.deliver({
      requestId: "",
      payload: {
        case: "navigateWebSurface",
        value: {
          tabId: "tab-ws",
          route: `/?workspaces=${encodeURIComponent(workspace.id)}`,
          activate: true,
          peek: false,
        },
      },
    });
    await expect(
      page.locator('[data-slot="desktop-web-tab"][data-tab-id="tab-ws"]'),
    ).toHaveAttribute("data-active", "true");

    await bridge.deliver({
      requestId: "",
      payload: { case: "closeWebTab", value: { tabId: "tab-appearance" } },
    });
    await expect(
      page.locator('[data-slot="desktop-web-tab"][data-tab-id="tab-appearance"]'),
    ).toHaveCount(0);

    // FocusWebSurface with restoreCaret focuses active editable input cleanly.
    await page.evaluate(() => {
      const active = document.querySelector('[data-slot="desktop-web-tab"][data-active="true"]');
      const editor = document.createElement("div");
      editor.id = "sigo-caret-probe";
      editor.setAttribute("contenteditable", "true");
      editor.textContent = "hello caret";
      active?.appendChild(editor);
    });
    await bridge.deliver({
      requestId: "",
      payload: { case: "focusWebSurface", value: { tabId: "tab-ws", restoreCaret: true } },
    });
    await expect
      .poll(() => page.evaluate(() => document.activeElement?.id))
      .toBe("sigo-caret-probe");
    expect(await bridge.readTokenStorageAudit()).toEqual([]);
  } finally {
    await site.dispose();
  }
});

test("browser mode without desktop bridge still redirects unauthenticated users to /login", async ({
  page,
}) => {
  const site = await startAccountSite();
  try {
    await page.goto(site.entry, { waitUntil: "domcontentloaded" });
    await expect.poll(() => new URL(page.url()).pathname).toBe("/login");
  } finally {
    await site.dispose();
  }
});
