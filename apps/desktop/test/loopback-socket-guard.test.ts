import type { BeforeSendResponse, OnBeforeSendHeadersListenerDetails, Session } from "electron";
import { expect, test } from "vitest";

import {
  isAccountServiceSocket,
  isDevHmrSocket,
  isRelaySocket,
  LoopbackSocketGuard,
} from "../src/loopback-socket-guard.ts";

// The renderer reaches Host daemon over its Secure channel port only (ADR-0083). A loopback WebSocket from
// the workbench window is allowed for one reason: the configured Relay or Account Service runs on loopback
// in development and tests.

const relay = new URL("http://127.0.0.1:4200");
const environment = "0b5c1f2e-6a4d-4c8b-9e2f-1a2b3c4d5e6f";

test("a browser socket to the discovered loopback Relay passes the guard", () => {
  expect(isRelaySocket(`ws://127.0.0.1:4200/v2/environments/${environment}/client`, relay)).toBe(
    true,
  );
});

test("other loopback sockets stay blocked even on the Relay origin", () => {
  for (const url of [
    `ws://127.0.0.1:4100/v2/environments/${environment}/client`,
    `ws://127.0.0.1:4200/v1/environments/${environment}/browser`,
    `ws://127.0.0.1:4200/v2/environments/${environment}/host`,
    `ws://127.0.0.1:4200/v1/environments/${environment}/tunnel/${environment}`,
    `ws://127.0.0.1:4200/v2/environments/not-an-id/client`,
    `ws://127.0.0.1:4200/v2/environments/${environment}/client?x=1`,
    "ws://127.0.0.1:4200/api/terminal/records",
  ])
    expect(isRelaySocket(url, relay)).toBe(false);
});

test("nothing passes without a discovered loopback Relay", () => {
  const url = `ws://127.0.0.1:4200/v2/environments/${environment}/client`;
  expect(isRelaySocket(url, undefined)).toBe(false);
  expect(isRelaySocket(url, new URL("https://relay.sigo.sh"))).toBe(false);
});

test("only permits Workspace sync sockets to the configured loopback Service", () => {
  const service = new URL("http://127.0.0.1:4600");
  const request = new URL(
    "ws://127.0.0.1:4600/v1/workspaces/27c7a650-de26-499e-b6c9-3cebc9fc8ba9/sync",
  );
  expect(isAccountServiceSocket(request, service)).toBe(true);
  expect(isAccountServiceSocket(request, undefined)).toBe(false);
  expect(isAccountServiceSocket(request, new URL("http://127.0.0.1:4601"))).toBe(false);
  expect(isAccountServiceSocket(new URL(request.href + "/rpc"), service)).toBe(false);
  expect(isAccountServiceSocket(new URL(request.href + "?extra=1"), service)).toBe(false);
});

test("permits collaborative Workspace rooms only at the configured loopback Service", () => {
  const service = new URL("http://127.0.0.1:4600");
  const room =
    "/v1/workspaces/27c7a650-de26-499e-b6c9-3cebc9fc8ba9/rooms/project-brief%3A296bb8de-2196-4f05-ad39-8d312359460a";
  const client = "?client=63615f6f-f87e-4840-aa83-905a8d760ea0";
  expect(isAccountServiceSocket(new URL(`ws://127.0.0.1:4600${room}${client}`), service)).toBe(
    true,
  );
  expect(isAccountServiceSocket(new URL(`ws://127.0.0.1:4601${room}${client}`), service)).toBe(
    false,
  );
  expect(
    isAccountServiceSocket(new URL(`ws://127.0.0.1:4600${room}/revisions${client}`), service),
  ).toBe(false);
  expect(
    isAccountServiceSocket(new URL(`ws://127.0.0.1:4600${room}${client}&extra=1`), service),
  ).toBe(false);
});

const WINDOW = 7;

/** Installs the guard on a stub session and reports whether a socket opened by `contents` is allowed. */
function guarded(options: Partial<ConstructorParameters<typeof LoopbackSocketGuard>[0]> = {}) {
  type Listener = (
    details: OnBeforeSendHeadersListenerDetails,
    callback: (reply: BeforeSendResponse) => void,
  ) => void;
  let urls: string[] = [];
  let listener: Listener | undefined;
  new LoopbackSocketGuard({
    contentsId: () => WINDOW,
    relay: async () => relay,
    service: () => new URL("http://127.0.0.1:4600"),
    ...options,
  }).install({
    webRequest: {
      onBeforeSendHeaders(filter: { urls: string[] }, next: Listener) {
        urls = filter.urls;
        listener = next;
      },
    },
  } as unknown as Session);
  return {
    urls: () => urls,
    allows: (url: string, contents = WINDOW, requestHeaders: Record<string, string> = {}) =>
      new Promise<boolean>((resolve) => {
        const details = { url, webContentsId: contents, requestHeaders };
        listener?.(details as unknown as OnBeforeSendHeadersListenerDetails, (reply) => {
          expect(reply.requestHeaders).toBeUndefined();
          resolve(!reply.cancel);
        });
      }),
  };
}

const relaySocket = `ws://127.0.0.1:4200/v2/environments/${environment}/client`;
const syncSocket = "ws://127.0.0.1:4600/v1/workspaces/27c7a650-de26-499e-b6c9-3cebc9fc8ba9/sync";

test("the guard inspects every loopback socket and passes only the configured Relay and Account Service", async () => {
  const guard = guarded();
  expect(guard.urls()).toEqual(["ws://127.0.0.1:*/*"]);
  expect(await guard.allows(relaySocket)).toBe(true);
  expect(await guard.allows(syncSocket)).toBe(true);
});

test.each([
  "ws://127.0.0.1:4100/api/channel/local",
  "ws://127.0.0.1:4100/api/terminal/records",
  "ws://127.0.0.1:4100/api/files/channel",
  "ws://127.0.0.1:4100/api/conversations/channel",
  "ws://127.0.0.1:4200/api/channel/local",
  "ws://127.0.0.1:4600/api/channel/local",
  "ws://127.0.0.1:9229/devtools",
])("the guard cancels %s", async (url) => {
  expect(await guarded().allows(url)).toBe(false);
});

test("the guard cancels every loopback socket when Relay and the Account Service are remote or unset", async () => {
  const remote = guarded({
    relay: async () => new URL("https://relay.sigo.sh"),
    service: () => new URL("https://api.sigo.sh"),
  });
  const unset = guarded({ relay: async () => undefined, service: () => undefined });
  for (const guard of [remote, unset]) {
    expect(await guard.allows(relaySocket)).toBe(false);
    expect(await guard.allows(syncSocket)).toBe(false);
  }
});

test("the guard cancels sockets from other contents, a closed window, or failed Relay discovery", async () => {
  expect(await guarded().allows(syncSocket, WINDOW + 1)).toBe(false);
  expect(await guarded({ contentsId: () => undefined }).allows(syncSocket)).toBe(false);
  const failed = guarded({ relay: () => Promise.reject(new Error("offline")) });
  expect(await failed.allows(relaySocket)).toBe(false);
});

test("dev mode admits only Vite HMR and ping sockets on the configured dev origin", async () => {
  const viteOrigin = new URL("http://127.0.0.1:5173");
  const hmrUrl = "ws://127.0.0.1:5173/?token=uNDJvKQ0gn1Q";
  expect(
    isDevHmrSocket(new URL(hmrUrl), viteOrigin, { "Sec-WebSocket-Protocol": "vite-hmr" }),
  ).toBe(true);
  expect(
    isDevHmrSocket(new URL(hmrUrl), viteOrigin, { "sec-websocket-protocol": "vite-ping" }),
  ).toBe(true);
  expect(isDevHmrSocket(new URL(hmrUrl), undefined, { "Sec-WebSocket-Protocol": "vite-hmr" })).toBe(
    false,
  );

  const devGuard = guarded({ devWebOrigin: viteOrigin });
  // Chromium invokes `onBeforeSendHeaders` before adding `Sec-WebSocket-Protocol` framing headers.
  expect(await devGuard.allows(hmrUrl, WINDOW, {})).toBe(true);
  expect(await devGuard.allows(hmrUrl, WINDOW, { "Sec-WebSocket-Protocol": "vite-hmr" })).toBe(
    true,
  );
  // Production guard (no devWebOrigin) still cancels HMR sockets.
  expect(await guarded().allows(hmrUrl, WINDOW, {})).toBe(false);
  // Proxied `/api/*`, `/preview/*`, wrong port, missing token, or non-Vite subprotocols stay blocked on the dev origin.
  for (const [blockedUrl, headers] of [
    ["ws://127.0.0.1:5173/api/channel/local?token=uNDJvKQ0gn1Q", {}],
    ["ws://127.0.0.1:5173/preview/app?token=uNDJvKQ0gn1Q", {}],
    ["ws://127.0.0.1:5174/?token=uNDJvKQ0gn1Q", {}],
    ["ws://127.0.0.1:5173/", {}],
    ["ws://127.0.0.1:5173/?token=uNDJvKQ0gn1Q&extra=1", {}],
    ["ws://127.0.0.1:5173/?token=uNDJvKQ0gn1Q", { "Sec-WebSocket-Protocol": "other" }],
  ] as const) {
    expect(await devGuard.allows(blockedUrl, WINDOW, headers)).toBe(false);
  }
});
