import assert from "node:assert/strict";

import { expect, test } from "vitest";

import { createTestAccount } from "./accounts.ts";
import { startService } from "./service.ts";

// Desktop 0.1.43 and older clients create a Workspace without an address (ADR-0136).

test("A client that sends no address gets a Workspace with a free one", async () => {
  const service = await startService();
  try {
    const db = await service.d1();
    const create = async (name: string, key: string): Promise<unknown> => {
      const { sessionToken } = await createTestAccount(db);
      const response = await service.fetch("/v1/workspaces", {
        method: "POST",
        headers: {
          Origin: "https://web.test",
          "Content-Type": "application/json",
          Authorization: `Bearer ${sessionToken}`,
        },
        body: JSON.stringify({ name, key, color: "tile-1" }),
      });
      assert.equal(response.status, 201, name);
      const workspace: unknown = await response.json();
      assert.ok(workspace && typeof workspace === "object" && "address" in workspace);
      return workspace.address;
    };
    expect(await create("Payments Team", "PAY")).toBe("payments-team");
    expect(await create("Payments Team", "PAY")).toBe("payments-team-2");
    expect(await create("支付", "ZF")).toBe("zf");
    expect(await create("Pricing", "PRI")).toBe("pricing-2");
    const racing = await Promise.all([1, 2, 3].map(() => create("Ledger", "LED")));
    expect(new Set(racing)).toEqual(new Set(["ledger", "ledger-2", "ledger-3"]));
  } finally {
    await service.dispose();
  }
});
