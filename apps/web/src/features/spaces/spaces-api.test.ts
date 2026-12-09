import { describe, expect, it } from "vitest";

import { desktopSpacesFetch } from "./spaces-api.ts";

describe("desktopSpacesFetch", () => {
  it("tunnels method, path, and JSON body through the Desktop proxy", async () => {
    const calls: unknown[] = [];
    const fetch = desktopSpacesFetch({
      request: (input) => {
        calls.push(input);
        return Promise.resolve({ status: 201, body: '{"id":"s1"}' });
      },
    });
    const response = await fetch(
      new Request("https://service.test/v1/spaces?x=1", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: '{"name":"Payments"}',
      }),
    );
    expect(calls).toEqual([
      { method: "POST", path: "/v1/spaces?x=1", body: '{"name":"Payments"}' },
    ]);
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ id: "s1" });
  });

  it("answers 401 when the Desktop has no Account session", async () => {
    const fetch = desktopSpacesFetch({ request: () => Promise.resolve(undefined) });
    const response = await fetch(new Request("https://service.test/v1/spaces"));
    expect(response.status).toBe(401);
  });

  it("answers a stable 502 when the Desktop proxy reply is malformed", async () => {
    const fetch = desktopSpacesFetch({
      request: () => Promise.resolve({ status: "200", body: 42 }),
    });
    const response = await fetch(new Request("https://service.test/v1/spaces"));
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: "invalid_proxy_reply" });
  });

  it("refuses methods the proxy does not allow", async () => {
    const fetch = desktopSpacesFetch({
      request: () => Promise.reject(new Error("must not be called")),
    });
    const response = await fetch(
      new Request("https://service.test/v1/spaces", { method: "PATCH" }),
    );
    expect(response.status).toBe(405);
  });
});
