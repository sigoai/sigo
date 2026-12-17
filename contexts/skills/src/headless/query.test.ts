import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";
import { createSigoQueryClient } from "@sigo/state/react";
import { describe, expect, it, vi } from "vitest";

import { skillsListQueryOptions } from "./index.ts";

describe("Skills headless queries", () => {
  it("uses the full Environment key and preserves a deterministic rejection", async () => {
    const denied = Object.assign(new Error("Forbidden"), { status: 403, code: "access_denied" });
    const call = vi.fn().mockRejectedValue(denied);
    const rpc = createFakeRpcClient(call);
    const first = skillsListQueryOptions("relay:https://a.example:env", rpc, "bot");
    const second = skillsListQueryOptions("relay:https://b.example:env", rpc, "bot");

    expect(first.queryKey).toEqual([
      "environment",
      "relay:https://a.example:env",
      "skills",
      "list",
      "bot",
    ]);
    expect(second.queryKey).not.toEqual(first.queryKey);
    const queryClient = createSigoQueryClient();
    await expect(queryClient.fetchQuery(first)).rejects.toBe(denied);
    expect(call).toHaveBeenCalledTimes(1);
    queryClient.clear();
  });
});
