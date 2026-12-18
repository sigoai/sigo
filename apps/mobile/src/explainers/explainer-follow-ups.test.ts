import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import type { ExplainerVersion } from "@sigo/explainers/contract";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("expo-crypto", () => ({ randomUUID: () => crypto.randomUUID() }));
vi.mock("../account/account-api.ts", () => ({ accountApi: vi.fn() }));
vi.mock("../environment/relay.ts", () => ({ relayConnectionFor: vi.fn() }));
vi.mock("./explainer-follow-up-device.ts", () => ({ trustedExplainerDevice: vi.fn() }));
vi.mock("./explainer-request.ts", () => ({
  mobileExplainerBearer: vi.fn(),
  mobileExplainerRequest: vi.fn(),
}));

import { responderLabel } from "./explainer-follow-up-label.ts";
import { resolveMobileVersionOrigin } from "./explainer-follow-ups.ts";
import { mobileExplainerRequest, type MobileExplainerAccess } from "./explainer-request.ts";

const explainerId = "8d0663ba-312b-4f43-960a-5ca775f8eb27";
const access: MobileExplainerAccess = {
  service: new URL("https://service.example"),
  accountId: "acct-1",
  bearerHash: "a".repeat(64),
};

function makeVersion(version: number, environmentId: string): ExplainerVersion {
  return {
    id: explainerId,
    version,
    title: "Sync",
    html: "<p>Page</p>",
    sourceNote: "Note",
    bytes: 11,
    publishedAt: 1_700_000_000_000,
    origin: {
      environmentId,
      repository: {
        root: "/repo",
        commit: "b".repeat(40),
        identity: "a".repeat(64),
      },
      conversation: { agent: "codex", id: "thread-1" },
    },
  };
}

afterEach(() => {
  vi.clearAllMocks();
});

describe("resolveMobileVersionOrigin", () => {
  it("uses the displayed version origin when id and version match", async () => {
    const displayed = makeVersion(2, "computer-a");
    const origin = await resolveMobileVersionOrigin(
      access,
      explainerId,
      2,
      displayed,
      new AbortController().signal,
    );
    expect(origin).toEqual(displayed.origin);
    expect(mobileExplainerRequest).not.toHaveBeenCalled();
  });

  it("fetches and returns historical version origin on 200", async () => {
    const historical = makeVersion(1, "computer-a");
    vi.mocked(mobileExplainerRequest).mockResolvedValue(Response.json(historical, { status: 200 }));
    const origin = await resolveMobileVersionOrigin(
      access,
      explainerId,
      1,
      makeVersion(2, "computer-b"),
      new AbortController().signal,
    );
    expect(origin).toEqual(historical.origin);
    expect(mobileExplainerRequest).toHaveBeenCalledTimes(1);
  });

  it("throws instead of returning undefined when fetching historical version fails", async () => {
    vi.mocked(mobileExplainerRequest).mockResolvedValue(
      new Response("unavailable", { status: 503 }),
    );
    await expect(
      resolveMobileVersionOrigin(
        access,
        explainerId,
        1,
        makeVersion(2, "computer-b"),
        new AbortController().signal,
      ),
    ).rejects.toThrow("Could not verify the source version for this follow-up. Try again.");
  });
});

describe("mobile follow-up responder labels and relay hygiene", () => {
  it("formats original conversation vs new agent responder labels", () => {
    expect(responderLabel("original-conversation")).toBe("Original conversation");
    expect(responderLabel("new-agent")).toBe("New agent");
    expect(responderLabel(undefined)).toBe("New agent");
  });

  it("keeps apps/mobile/src/environment/relay.ts free of top-level static expo-crypto imports", () => {
    const relaySource = readFileSync(
      resolve(import.meta.dirname, "../environment/relay.ts"),
      "utf8",
    );
    expect(relaySource).not.toMatch(/^import\s+.*from\s+["']expo-crypto["']/m);
  });
});
