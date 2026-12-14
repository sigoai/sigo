import { expect, test } from "vitest";

import {
  isRelaySocket,
  isWorkspaceServiceSocket,
  isStreamChannelPath,
  recordsHandshakeHeaders,
} from "../src/records-handshake.ts";

// When Host daemon is not managed by Desktop, the page's data channel worker connects directly to its
// loopback WebSocket (SIGO-289). The Local owner cookie stays in the main process: the main process
// injects the cookie and the Origin recognized by Host daemon during the handshake, only for handshakes
// from the workbench to the current Host daemon data channel.

const owner = { cookie: "sigo_local=abc", origin: new URL("http://127.0.0.1:4100") };
const page = {
  Origin: "sigo-local://workbench",
  "Sec-WebSocket-Protocol": "sigo.terminal-records.v1",
};

test("adds the local owner cookie and Host daemon origin while forwarding other handshake headers unchanged", () => {
  expect(
    recordsHandshakeHeaders(
      {
        url: "ws://127.0.0.1:4100/api/terminal/records",
        requestHeaders: { ...page, Cookie: "x=1" },
      },
      owner,
    ),
  ).toEqual({
    Origin: "http://127.0.0.1:4100",
    Cookie: "sigo_local=abc",
    "Sec-WebSocket-Protocol": "sigo.terminal-records.v1",
  });
});

test("别的端口、别的路径、带查询或账号、不是工作台发起的：不补，交给调用方拒绝", () => {
  for (const [url, headers] of [
    ["ws://127.0.0.1:4101/api/terminal/records", page],
    ["ws://127.0.0.1:4100/api/terminal/other", page],
    ["ws://127.0.0.1:4100/api/terminal/records?proof=x", page],
    ["ws://user@127.0.0.1:4100/api/terminal/records", page],
    ["ws://localhost:4100/api/terminal/records", page],
    ["ws://127.0.0.1:4100/api/terminal/records", { Origin: "http://evil.example" }],
    ["ws://127.0.0.1:4100/api/terminal/records", {}],
  ] as const)
    expect(recordsHandshakeHeaders({ url, requestHeaders: headers }, owner)).toBeUndefined();
});

test("workbench handshake to the Files channel injects local owner cookie and Host daemon Origin", () => {
  expect(
    recordsHandshakeHeaders(
      {
        url: "ws://127.0.0.1:4100/api/files/channel",
        requestHeaders: {
          Origin: "sigo-local://workbench",
          "Sec-WebSocket-Protocol": "sigo.files.v1",
          Cookie: "stale=1",
        },
      },
      owner,
    ),
  ).toEqual({
    Origin: "http://127.0.0.1:4100",
    Cookie: "sigo_local=abc",
    "Sec-WebSocket-Protocol": "sigo.files.v1",
  });
});

test("workbench handshake to the Chat channel injects local owner cookie and Host daemon Origin", () => {
  expect(
    recordsHandshakeHeaders(
      {
        url: "ws://127.0.0.1:4100/api/conversations/channel",
        requestHeaders: {
          Origin: "sigo-local://workbench",
          "Sec-WebSocket-Protocol": "sigo.conversations.v1",
        },
      },
      owner,
    ),
  ).toEqual({
    Origin: "http://127.0.0.1:4100",
    Cookie: "sigo_local=abc",
    "Sec-WebSocket-Protocol": "sigo.conversations.v1",
  });
});

test("every stream channel path gets the owner cookie, not only terminal records", () => {
  expect(
    ["/api/terminal/records", "/api/files/channel", "/api/conversations/channel"].every(
      isStreamChannelPath,
    ),
  ).toBe(true);
  expect(isStreamChannelPath("/api/relay")).toBe(false);
});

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
  expect(isWorkspaceServiceSocket(request, service)).toBe(true);
  expect(isWorkspaceServiceSocket(request, undefined)).toBe(false);
  expect(isWorkspaceServiceSocket(request, new URL("http://127.0.0.1:4601"))).toBe(false);
  expect(isWorkspaceServiceSocket(new URL(request.href + "/rpc"), service)).toBe(false);
  expect(isWorkspaceServiceSocket(new URL(request.href + "?extra=1"), service)).toBe(false);
});

test("permits collaborative Workspace rooms only at the configured loopback Service", () => {
  const service = new URL("http://127.0.0.1:4600");
  const room =
    "/v1/workspaces/27c7a650-de26-499e-b6c9-3cebc9fc8ba9/rooms/project-brief%3A296bb8de-2196-4f05-ad39-8d312359460a";
  const client = "?client=63615f6f-f87e-4840-aa83-905a8d760ea0";
  expect(isWorkspaceServiceSocket(new URL(`ws://127.0.0.1:4600${room}${client}`), service)).toBe(
    true,
  );
  expect(isWorkspaceServiceSocket(new URL(`ws://127.0.0.1:4601${room}${client}`), service)).toBe(
    false,
  );
  expect(
    isWorkspaceServiceSocket(new URL(`ws://127.0.0.1:4600${room}/revisions${client}`), service),
  ).toBe(false);
  expect(
    isWorkspaceServiceSocket(new URL(`ws://127.0.0.1:4600${room}${client}&extra=1`), service),
  ).toBe(false);
});
