import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { hasWorkspaceIsolation } from "./cloudflare.ts";

// The live API also has bindings without `text`, such as D1 and Durable Objects.
const version = (bindings: unknown[]) =>
  Response.json({
    success: true,
    result: { resources: { bindings: [{ name: "DB", type: "d1", id: "database" }, ...bindings] } },
  });
const respond = (response: Response) =>
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => response),
  );

beforeEach(() => {
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "0".repeat(32));
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("reads Workspace isolation from the deployed API version", async () => {
  respond(version([{ name: "SIGO_WORKSPACE_ISOLATION", type: "plain_text", text: "1" }]));
  await expect(hasWorkspaceIsolation("staging", "live", "token")).resolves.toBe(true);
  respond(version([{ name: "SIGO_RELEASE_SHA", type: "plain_text", text: "sha" }]));
  await expect(hasWorkspaceIsolation("staging", "live", "token")).resolves.toBe(false);
});

it("never reports an unreadable API version as one without isolation", async () => {
  respond(new Response(null, { status: 503 }));
  await expect(hasWorkspaceIsolation("staging", "live", "token")).rejects.toThrow("HTTP 503");
  respond(Response.json({ success: true, result: {} }));
  await expect(hasWorkspaceIsolation("staging", "live", "token")).rejects.toThrow("resources");
});
