import { describe, expect, test, vi } from "vitest";

import { devContentSecurityPolicy } from "../src/dev-workbench.ts";
import { workbenchHeaders } from "../src/workbench-headers.ts";
import { serveWorkbench } from "../src/workbench-protocol.ts";

// The workbench protocol serves pages and static files only (ADR-0083): `/api/` is a reserved prefix
// that always answers 404, while every other path keeps reaching the page server.

function target(authorized = true) {
  const pages: string[] = [];
  return {
    pages,
    protocol: {
      authorized,
      servePage: (_request: Request, pathname: string) => {
        pages.push(pathname);
        return Promise.resolve(new Response("page", { status: 200 }));
      },
    },
  };
}

function request(path: string, method = "GET") {
  return new Request(`sigo-local://workbench${path}`, {
    method,
    ...(method === "POST" && { body: "{}" }),
  });
}

describe("serveWorkbench", () => {
  test.each([
    ["/api/terminals", "POST"],
    ["/api/terminals", "GET"],
    ["/api/layout?x=1", "POST"],
    ["/api/local/session", "POST"],
    ["/api", "GET"],
    ["/%61pi/terminals", "POST"],
    ["/API/terminals", "GET"],
    ["//api/terminals", "POST"],
  ])("answers 404 for %s (%s) without reaching the page server", async (path, method) => {
    for (const authorized of [true, false]) {
      const { pages, protocol } = target(authorized);
      const reply = await serveWorkbench(request(path, method), protocol);
      expect(reply.status).toBe(404);
      expect(await reply.text()).toBe("");
      expect(reply.headers.get("X-Content-Type-Options")).toBe("nosniff");
      expect(pages).toEqual([]);
    }
  });

  test("serves pages and development assets outside /api/ by path", async () => {
    const { pages, protocol } = target();
    for (const path of ["/", "/@vite/client?v=1", "/assets/api.js", "/computers/x/api"])
      expect((await serveWorkbench(request(path), protocol)).status).toBe(200);
    expect(pages).toEqual(["/", "/@vite/client", "/assets/api.js", "/computers/x/api"]);
  });

  test("refuses other origins, closed windows, and non-GET page requests", async () => {
    const closed = target(false);
    expect((await serveWorkbench(request("/"), closed.protocol)).status).toBe(403);
    const open = target();
    expect((await serveWorkbench(request("/", "POST"), open.protocol)).status).toBe(405);
    expect([...closed.pages, ...open.pages]).toEqual([]);
  });

  test("answers 503 when the page cannot be built yet", async () => {
    const failed = { authorized: true, servePage: () => Promise.reject(new Error("no daemon")) };
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect((await serveWorkbench(request("/"), failed)).status).toBe(503);
    expect(log).toHaveBeenCalledOnce();
    log.mockRestore();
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

  test("with an active Account Service origin, connect-src allows both HTTP(S) and WS(S) for Workspace sync and CollabRoom", () => {
    const prod =
      workbenchHeaders(new URL("https://relay.sigo.sh"), new URL("https://api.sigo.sh"))[
        "Content-Security-Policy"
      ] ?? "";
    expect(prod).toContain(
      "connect-src 'self' ws://127.0.0.1:* wss://relay.sigo.sh https://api.sigo.sh wss://api.sigo.sh;",
    );

    const local =
      workbenchHeaders(new URL("http://127.0.0.1:8788"), new URL("http://127.0.0.1:8787"))[
        "Content-Security-Policy"
      ] ?? "";
    expect(local).toContain(
      "connect-src 'self' ws://127.0.0.1:* ws://127.0.0.1:8788 http://127.0.0.1:8787 ws://127.0.0.1:8787;",
    );

    // Self-host single-origin deduplicates the shared wss:// origin.
    const selfHost =
      workbenchHeaders(new URL("https://sigo.example.com"), new URL("https://sigo.example.com"))[
        "Content-Security-Policy"
      ] ?? "";
    expect(selfHost).toContain(
      "connect-src 'self' ws://127.0.0.1:* wss://sigo.example.com https://sigo.example.com;",
    );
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

  test("with an active Account Service origin, dev connect-src also allows Service HTTP(S) and WS(S)", () => {
    const policy = devContentSecurityPolicy(
      VITE,
      new URL("http://127.0.0.1:8788"),
      new URL("http://127.0.0.1:8787"),
    );
    expect(policy).toContain(
      "connect-src 'self' ws://127.0.0.1:* ws://127.0.0.1:5173 ws://127.0.0.1:8788 http://127.0.0.1:8787 ws://127.0.0.1:8787;",
    );
  });

  test("without a Relay origin, only the loopback data channel and Vite HMR are allowed", () => {
    expect(devContentSecurityPolicy(VITE, undefined)).toContain(
      "connect-src 'self' ws://127.0.0.1:* ws://127.0.0.1:5173;",
    );
  });
});
