import { describe, expect, test } from "vitest";

import { devContentSecurityPolicy } from "../src/dev-workbench.ts";
import type { OwnerSession } from "../src/host-daemon-client.ts";
import { workbenchHeaders } from "../src/workbench-headers.ts";
import { serveWorkbenchApi } from "../src/workbench-protocol.ts";

// Desktop protocol forwards literal `/api/...` requests verbatim to the local Host daemon (ADR-0014):
// pages use same-origin `/api` just like a local browser, without parsing computer segments or
// rewriting paths. Other computers under the account are opened by the renderer via the Web Relay
// client; the main process does not open Relay connections.

const OTHER = "1b2c3d4e-5f60-4a7b-8c9d-0e1f2a3b4c5d";

function window() {
  const forwarded: string[] = [];
  const hostDaemon = {
    fetch: async ({ path }: { path: string }) => {
      forwarded.push(path);
      return new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } });
    },
  } as unknown as OwnerSession;
  return { forwarded, window: { lifetime: new AbortController(), hostDaemon } };
}

function post(path: string) {
  return new Request(`sigo-local://workbench${path}`, { method: "POST", body: "{}" });
}

describe("serveWorkbenchApi", () => {
  test("forwards API requests with the query and computer segment intact", async () => {
    const { forwarded, window: current } = window();
    expect((await serveWorkbenchApi(post("/api/terminals?x=1"), current)).status).toBe(200);
    expect(
      (await serveWorkbenchApi(post(`/api/computers/${OTHER}/terminals`), current)).status,
    ).toBe(200);
    expect(forwarded).toEqual(["/api/terminals?x=1", `/api/computers/${OTHER}/terminals`]);
  });

  test("本机认证端点不对渲染进程开放", async () => {
    const { forwarded, window: current } = window();
    expect((await serveWorkbenchApi(post("/api/local/session"), current)).status).toBe(404);
    expect(forwarded).toEqual([]);
  });
});

describe("workbenchHeaders", () => {
  const csp = (relay: URL | undefined) => workbenchHeaders(relay)["Content-Security-Policy"] ?? "";

  test("with a discovered Relay origin, connect-src adds only that Relay WebSocket source besides the loopback data channel", () => {
    expect(csp(new URL("https://relay.example.com"))).toContain(
      "connect-src 'self' ws://127.0.0.1:* wss://relay.example.com;",
    );
    expect(csp(new URL("http://127.0.0.1:8787"))).toContain(
      "connect-src 'self' ws://127.0.0.1:* ws://127.0.0.1:8787;",
    );
  });

  test("without a Relay origin, only the loopback data channel WebSocket is allowed (SIGO-289)", () => {
    expect(csp(undefined)).toContain("connect-src 'self' ws://127.0.0.1:*;");
    expect(csp(undefined)).not.toContain("http");
    expect(csp(undefined)).toContain("default-src 'self'");
  });

  test("other directives are unchanged: no https fetch, inline scripts, or external frames", () => {
    const policy = csp(new URL("https://relay.example.com"));
    expect(policy).not.toContain("https://relay.example.com");
    expect(policy).toContain("script-src 'self' 'wasm-unsafe-eval'");
    expect(policy).toContain("frame-ancestors 'none'");
  });
});

describe("开发模式 CSP（SIGO-168 × SIGO-167）", () => {
  const VITE = "http://127.0.0.1:5173";

  test("with a discovered Relay origin, connect-src allows Vite HMR and that Relay WebSocket only", () => {
    const policy = devContentSecurityPolicy(VITE, new URL("https://relay.example.com"));
    expect(policy).toContain(
      "connect-src 'self' ws://127.0.0.1:* ws://127.0.0.1:5173 wss://relay.example.com;",
    );
    expect(policy).not.toContain("https://relay.example.com");
  });

  test("without a Relay origin, only the loopback data channel and Vite HMR are allowed", () => {
    expect(devContentSecurityPolicy(VITE, undefined)).toContain(
      "connect-src 'self' ws://127.0.0.1:* ws://127.0.0.1:5173;",
    );
  });
});
