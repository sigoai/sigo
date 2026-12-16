import type { ExplainerVersion } from "@sigo/explainers/contract";
import { describe, expect, it, vi } from "vitest";

import type { AccountTransport } from "../account/account-transport.ts";
import { webAccess } from "../security/access-scopes.ts";
import { resolveVersionOrigin } from "./use-explainer-follow-ups.ts";

const explainerId = "8d0663ba-312b-4f43-960a-5ca775f8eb27";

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

describe("resolveVersionOrigin", () => {
  it("uses the displayed version origin when id and version match", async () => {
    const fetch = vi.fn<AccountTransport["fetch"]>();
    const lease = webAccess.lease({
      origin: "https://service.example",
      environmentId: "computer-a",
    });
    const displayed = makeVersion(2, "computer-a");
    const origin = await resolveVersionOrigin(
      {
        origin: "https://service.example",
        accountId: "acct-1",
        lease,
        transport: { origin: "https://service.example", fetch },
      },
      explainerId,
      2,
      displayed,
    );
    expect(origin).toEqual(displayed.origin);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("fetches and returns historical version origin on 200", async () => {
    const historical = makeVersion(1, "computer-a");
    const fetch = vi
      .fn<AccountTransport["fetch"]>()
      .mockResolvedValue(Response.json(historical, { status: 200 }));
    const lease = webAccess.lease({
      origin: "https://service.example",
      environmentId: "computer-a",
    });
    const origin = await resolveVersionOrigin(
      {
        origin: "https://service.example",
        accountId: "acct-1",
        lease,
        transport: { origin: "https://service.example", fetch },
      },
      explainerId,
      1,
      makeVersion(2, "computer-b"),
    );
    expect(origin).toEqual(historical.origin);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("throws instead of returning undefined when fetching historical version fails", async () => {
    const fetch = vi
      .fn<AccountTransport["fetch"]>()
      .mockResolvedValue(new Response("unavailable", { status: 503 }));
    const lease = webAccess.lease({
      origin: "https://service.example",
      environmentId: "computer-a",
    });
    await expect(
      resolveVersionOrigin(
        {
          origin: "https://service.example",
          accountId: "acct-1",
          lease,
          transport: { origin: "https://service.example", fetch },
        },
        explainerId,
        1,
        makeVersion(2, "computer-b"),
      ),
    ).rejects.toThrow("Couldn't verify the source version for this follow-up. Try again.");
  });
});
