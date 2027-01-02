import { generatePersonalAccessToken } from "@sigo/accounts/contract";
import {
  AccountTokenStatus,
  decodeWebToNative,
  DESKTOP_BRIDGE_GLOBAL_KEY,
  encodeNativeToWeb,
  SensitiveActionErrorCode,
  type DesktopBridgeTransport,
  type NativeToWebInit,
  type WebToNative,
} from "@sigo/desktop-bridge";
import { createTestQueryClient } from "@sigo/state/testing";
import { isRedirect, type ParsedLocation } from "@tanstack/react-router";
import { afterEach, describe, expect, test, vi } from "vitest";

import { readAccountBearerToken, readAccountSession } from "../account/account-api.ts";
import { requireAccount } from "../account/account-session.ts";
import { signOut } from "../account/sign-out.ts";
import { computerClient, environmentClient } from "../environment/environment-api.ts";
import { enforceShell } from "../environment/shell-guard.ts";
import { registerActiveDesktopHost, unregisterActiveDesktopHost } from "./carrier-opener.ts";
import { createDesktopHost, type DesktopHost } from "./desktop-host.ts";

const SERVICE = new URL("https://api.sigo.test");

function createFakeTransport(serviceOrigin: string = SERVICE.origin) {
  const sent: WebToNative[] = [];
  const listeners = new Set<(bytes: Uint8Array) => void>();
  const transport: DesktopBridgeTransport = {
    host: "desktop",
    serviceOrigin,
    send(bytes) {
      sent.push(decodeWebToNative(bytes));
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  const deliver = (msg: NativeToWebInit) => {
    const encoded = encodeNativeToWeb(msg);
    for (const listener of listeners) listener(encoded);
  };
  return { transport, sent, deliver };
}

function fakeLocation(pathname = "/"): ParsedLocation {
  return {
    pathname,
    search: {},
    searchStr: "",
    hash: "",
    href: pathname,
    state: {},
    maskedLocation: undefined,
    external: false,
    publicHref: pathname,
  } as unknown as ParsedLocation;
}

describe("DesktopHost (host: desktop mode)", () => {
  const hostsToDispose: DesktopHost[] = [];

  afterEach(() => {
    for (const host of hostsToDispose.splice(0)) host.dispose();
    delete (window as unknown as Record<string, unknown>)[DESKTOP_BRIDGE_GLOBAL_KEY];
    vi.restoreAllMocks();
  });

  test("never reads or writes localStorage token keys and requests native sign-in without redirecting to /login", async () => {
    const { transport, sent, deliver } = createFakeTransport();
    (window as unknown as Record<string, unknown>)[DESKTOP_BRIDGE_GLOBAL_KEY] = transport;
    const desktopHost = createDesktopHost(transport);
    hostsToDispose.push(desktopHost);

    const getSpy = vi.spyOn(Storage.prototype, "getItem");
    const setSpy = vi.spyOn(Storage.prototype, "setItem");
    const removeSpy = vi.spyOn(Storage.prototype, "removeItem");

    expect(readAccountBearerToken(SERVICE)).toBeUndefined();

    const queryClient = createTestQueryClient();
    const guardPromise = requireAccount({
      queryClient,
      service: SERVICE,
      location: fakeLocation("/"),
      desktopHost,
    });

    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.payload.case).toBe("requestAccountToken");
    deliver({
      requestId: sent[0]?.requestId ?? "",
      payload: {
        case: "accountToken",
        value: {
          status: AccountTokenStatus.SIGNED_OUT,
          serviceOrigin: SERVICE.origin,
          token: "",
          expiresAtMs: 0n,
          accountId: "",
        },
      },
    });

    await expect(guardPromise).resolves.toBeUndefined();
    expect(sent.some((msg) => msg.payload.case === "requestNativeSignIn")).toBe(true);

    // Zero token localStorage touches (sigo-account:*).
    const tokenKeyCalls = [
      ...getSpy.mock.calls.map(([key]) => key),
      ...setSpy.mock.calls.map(([key]) => key),
      ...removeSpy.mock.calls.map(([key]) => key),
    ].filter((key) => typeof key === "string" && key.startsWith("sigo-account:"));
    expect(tokenKeyCalls).toEqual([]);
  });

  test("reports the unsynced changes of all Workspaces as one, again after a page load, and none after sign-out", () => {
    const { transport, sent, deliver } = createFakeTransport();
    const desktopHost = createDesktopHost(transport);
    hostsToDispose.push(desktopHost);
    const reports = () =>
      sent.flatMap(({ payload }) =>
        payload.case === "reportUnsyncedChanges"
          ? [{ changes: payload.value.changes, syncStopped: payload.value.syncStopped }]
          : [],
      );

    desktopHost.update.reportUnsynced("ws-1", { changes: 0, syncStopped: false });
    expect(reports()).toEqual([]);
    desktopHost.update.reportUnsynced("ws-1", { changes: 2, syncStopped: true });
    // One Workspace can still sync, so waiting makes sense.
    desktopHost.update.reportUnsynced("ws-2", { changes: 1, syncStopped: false });
    desktopHost.update.reportUnsynced("ws-2", { changes: 1, syncStopped: false });
    desktopHost.notifyWebSurfaceReady("/", 0);
    deliver({
      requestId: "",
      payload: {
        case: "accountToken",
        value: {
          status: AccountTokenStatus.SIGNED_OUT,
          serviceOrigin: SERVICE.origin,
          token: "",
          expiresAtMs: 0n,
          accountId: "",
        },
      },
    });
    expect(reports()).toEqual([
      { changes: 2, syncStopped: true },
      { changes: 3, syncStopped: false },
      { changes: 3, syncStopped: false },
      { changes: 0, syncStopped: false },
    ]);
  });

  test("enforceShell redirects /login away to / and requests native sign-in", () => {
    const { transport, sent } = createFakeTransport();
    const desktopHost = createDesktopHost(transport);
    hostsToDispose.push(desktopHost);

    let thrown: unknown;
    try {
      enforceShell({ desktopHost }, { requestSignIn: true });
    } catch (error) {
      thrown = error;
    }
    expect(isRedirect(thrown)).toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.payload.case).toBe("requestNativeSignIn");
  });

  test.each(["session", "request"])(
    "a canceled %s does not ask for native sign-in when the token arrives late",
    async (kind) => {
      const { transport, sent, deliver } = createFakeTransport();
      const desktopHost = createDesktopHost(transport);
      hostsToDispose.push(desktopHost);
      const controller = new AbortController();
      const { signal } = controller;
      const read =
        kind === "session"
          ? readAccountSession(SERVICE, signal, desktopHost)
          : desktopHost.authenticatedFetch(SERVICE)(new Request(SERVICE, { signal }));
      await vi.waitFor(() => expect(sent).toHaveLength(1));
      controller.abort();
      deliver({
        requestId: sent[0]?.requestId ?? "",
        payload: {
          case: "accountToken",
          value: {
            status: AccountTokenStatus.SIGNED_OUT,
            serviceOrigin: SERVICE.origin,
            token: "",
            expiresAtMs: 0n,
            accountId: "",
          },
        },
      });
      await expect(read).rejects.toMatchObject({ name: "AbortError" });
      expect(sent).toHaveLength(1);
    },
  );

  test.each([200, 401])("ignores a late session reply (%i) after sign-out", async (status) => {
    const { transport, sent, deliver } = createFakeTransport();
    const desktopHost = createDesktopHost(transport);
    hostsToDispose.push(desktopHost);
    deliver({
      requestId: "",
      payload: {
        case: "accountToken",
        value: {
          status: AccountTokenStatus.AUTHENTICATED,
          serviceOrigin: SERVICE.origin,
          token: "jwt-before-sign-out",
          expiresAtMs: BigInt(Date.now() + 900_000),
          accountId: "acct-1",
        },
      },
    });
    let reply: (response: Response) => void = () => undefined;
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockReturnValue(new Promise((resolve) => (reply = resolve)));
    const session = readAccountSession(SERVICE, undefined, desktopHost);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    await signOut(SERVICE, desktopHost);
    const afterSignOut = vi.spyOn(desktopHost, "getToken").mockResolvedValue(undefined);
    reply(
      Response.json(
        {
          user: { id: "acct-1", name: "Ada", email: "ada@example.test", image: null },
          session: { expiresAt: new Date(Date.now() + 60_000).toISOString() },
        },
        { status },
      ),
    );
    await expect(session).resolves.toBeNull();
    expect(afterSignOut).not.toHaveBeenCalled();
    expect(sent.map(({ payload }) => payload.case)).toEqual(["requestSignOut"]);
  });

  test("reads session with bridged JWT, retries idempotent GET on 401 with forced refresh, and signs out over bridge", async () => {
    const { transport, sent, deliver } = createFakeTransport();
    (window as unknown as Record<string, unknown>)[DESKTOP_BRIDGE_GLOBAL_KEY] = transport;
    const desktopHost = createDesktopHost(transport);
    hostsToDispose.push(desktopHost);

    const seenAuthHeaders: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const req = input instanceof Request ? input : new Request(input, init);
      const auth = req.headers.get("Authorization") ?? "";
      seenAuthHeaders.push(auth);
      if (req.url.endsWith("/api/auth/get-session")) {
        return new Response(
          JSON.stringify({
            user: { id: "acct-1", name: "Ada", email: "ada@example.test", image: null },
            session: { expiresAt: new Date(Date.now() + 60_000).toISOString() },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (auth === "Bearer jwt-stale") {
        return new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 });
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    const sessionPromise = readAccountSession(SERVICE, undefined, desktopHost);
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    deliver({
      requestId: sent[0]?.requestId ?? "",
      payload: {
        case: "accountToken",
        value: {
          status: AccountTokenStatus.AUTHENTICATED,
          serviceOrigin: SERVICE.origin,
          token: "jwt-stale",
          expiresAtMs: BigInt(Date.now() + 60_000),
          accountId: "acct-1",
        },
      },
    });
    const session = await sessionPromise;
    expect(session?.user.id).toBe("acct-1");

    const authFetch = desktopHost.authenticatedFetch(SERVICE);
    const dataPromise = authFetch(new Request(`${SERVICE.origin}/v1/workspaces`));
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]?.payload).toEqual({
      case: "requestAccountToken",
      value: expect.objectContaining({ forceRefresh: true }),
    });
    deliver({
      requestId: sent[1]?.requestId ?? "",
      payload: {
        case: "accountToken",
        value: {
          status: AccountTokenStatus.AUTHENTICATED,
          serviceOrigin: SERVICE.origin,
          token: "jwt-fresh",
          expiresAtMs: BigInt(Date.now() + 900_000),
          accountId: "acct-1",
        },
      },
    });

    const response = await dataPromise;
    expect(response.status).toBe(200);
    expect(seenAuthHeaders).toEqual(["Bearer jwt-stale", "Bearer jwt-stale", "Bearer jwt-fresh"]);

    await signOut(SERVICE, desktopHost);
    expect(sent.at(-1)?.payload.case).toBe("requestSignOut");
    expect(desktopHost.getSnapshot().status).toBe("signed_out");
  });

  test("dispatches PAT creation intent over bridge and validates returned token", async () => {
    const { transport, sent, deliver } = createFakeTransport();
    const desktopHost = createDesktopHost(transport);
    hostsToDispose.push(desktopHost);

    const token = generatePersonalAccessToken();
    const createPromise = desktopHost.createPersonalAccessToken(
      { name: "Desktop CI", expiresInDays: 90 },
      SERVICE.origin,
    );
    expect(sent).toHaveLength(1);
    const req = sent[0]!;
    deliver({
      requestId: req.requestId,
      payload: {
        case: "sensitiveAccountAction",
        value: {
          outcome: {
            case: "createdPersonalAccessToken",
            value: {
              id: "pat-1",
              name: "Desktop CI",
              displayPrefix: token.slice(0, 13),
              expiresAtMs: BigInt(Date.now() + 90 * 86_400_000),
              createdAtMs: BigInt(Date.now()),
              token,
            },
          },
        },
      },
    });
    const created = await createPromise;
    expect(created.token).toBe(token);
    expect(created.name).toBe("Desktop CI");

    const failedPromise = desktopHost.createPersonalAccessToken(
      { name: "Cancelled", expiresInDays: null },
      SERVICE.origin,
    );
    const req2 = sent[1]!;
    deliver({
      requestId: req2.requestId,
      payload: {
        case: "sensitiveAccountAction",
        value: {
          outcome: {
            case: "error",
            value: {
              code: SensitiveActionErrorCode.CANCELLED,
              message: "Cancelled",
              httpStatus: 0,
            },
          },
        },
      },
    });
    await expect(failedPromise).rejects.toMatchObject({
      code: SensitiveActionErrorCode.CANCELLED,
    });
  });

  test("replaces the route of the tab that asked, not of the active tab", () => {
    const { transport, deliver } = createFakeTransport();
    const desktopHost = createDesktopHost(transport);
    hostsToDispose.push(desktopHost);
    for (const [index, tabId] of ["bot:new", "workspaces"].entries()) {
      deliver({
        requestId: String(index + 1),
        payload: {
          case: "navigateWebSurface",
          value: { tabId, route: `/?from=${tabId}`, activate: true, peek: false },
        },
      });
    }
    desktopHost.updateTabRoute("bot:new", "/computers/e/bots/b");
    expect(desktopHost.getTabPool().tabs.map(({ tabId, route }) => [tabId, route])).toEqual([
      ["bot:new", "/computers/e/bots/b"],
      ["workspaces", "/?from=workspaces"],
    ]);
  });

  test("reaches another computer through the carrier instead of the current one", () => {
    const { transport } = createFakeTransport();
    const desktopHost = createDesktopHost(transport);
    hostsToDispose.push(desktopHost);
    registerActiveDesktopHost(desktopHost);
    const current = environmentClient({ via: "local", environmentId: "env-local" });
    const scope = {
      host: true,
      client: current,
      localEnvironmentId: "env-local",
      service: SERVICE,
      relayAccount: undefined,
    };
    expect(computerClient(scope, "env-local")).toBe(current);
    expect(computerClient(scope, "env-cloud").target.environmentId).toBe("env-cloud");
    unregisterActiveDesktopHost(desktopHost);
  });

  test("filters stale focus handoffs by generation and routes restore through the tab controller", () => {
    const { transport, deliver } = createFakeTransport();
    const desktopHost = createDesktopHost(transport);
    hostsToDispose.push(desktopHost);

    const focusEvents: Array<{
      tabId: string;
      route: string;
      restoreCaret: boolean;
      generation: number;
    }> = [];
    const stateEvents: Array<{ pageFocused: boolean; generation: number }> = [];
    desktopHost.onFocusSurface((event) => focusEvents.push(event));
    desktopHost.onFocusState((event) => stateEvents.push(event));

    const captured: string[] = [];
    const restores: Array<{
      tabId: string;
      route: string;
      restoreCaret: boolean;
      generation: number;
    }> = [];
    desktopHost.registerTabFocusController({
      captureActiveTab: () => captured.push("capture"),
      restoreTabFocus: (request) => {
        restores.push(request);
        return true;
      },
    });

    deliver({
      requestId: "",
      payload: { case: "webFocusState", value: { pageFocused: false, generation: 4n } },
    });
    expect(desktopHost.isPageFocusSuspended()).toBe(true);
    expect(desktopHost.getFocusGeneration()).toBe(4);
    desktopHost.captureActiveTabFocus();
    expect(captured).toEqual(["capture"]);

    // Stale focus restore from an older native generation is ignored.
    deliver({
      requestId: "",
      payload: {
        case: "focusWebSurface",
        value: { tabId: "primary", restoreCaret: true, generation: 3n, route: "/payments/tasks" },
      },
    });
    expect(focusEvents).toEqual([]);
    expect(
      desktopHost.restoreTabFocus({
        tabId: "primary",
        route: "/payments/tasks",
        restoreCaret: true,
        generation: 3,
      }),
    ).toBe(false);

    deliver({
      requestId: "",
      payload: { case: "webFocusState", value: { pageFocused: true, generation: 5n } },
    });
    expect(desktopHost.isPageFocusSuspended()).toBe(false);
    deliver({
      requestId: "",
      payload: {
        case: "focusWebSurface",
        value: { tabId: "primary", restoreCaret: true, generation: 5n, route: "/payments/tasks" },
      },
    });
    expect(focusEvents).toEqual([
      { tabId: "primary", restoreCaret: true, generation: 5, route: "/payments/tasks" },
    ]);
    expect(stateEvents).toEqual([
      { pageFocused: false, generation: 4 },
      { pageFocused: true, generation: 5 },
    ]);
    expect(desktopHost.isFocusGenerationCurrent(5)).toBe(true);
    expect(desktopHost.isFocusGenerationCurrent(4)).toBe(false);
    expect(
      desktopHost.restoreTabFocus({
        tabId: "primary",
        route: "/payments/tasks",
        restoreCaret: true,
        generation: 5,
      }),
    ).toBe(true);
    expect(restores).toEqual([
      { tabId: "primary", route: "/payments/tasks", restoreCaret: true, generation: 5 },
    ]);
  });
});
