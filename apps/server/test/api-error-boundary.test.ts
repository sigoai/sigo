import assert from "node:assert/strict";

import { afterEach, describe, test } from "vitest";

import { createTestAccount } from "./accounts.ts";
import { startService, type TestService } from "./service.ts";

describe("API error boundary", () => {
  let service: TestService | undefined;

  afterEach(async () => {
    await service?.dispose();
    service = undefined;
  });

  test("an unexpected failure is a readable 500 for the Web origin, without internals", async () => {
    service = await startService();
    const d1 = await service.d1();
    const account = await createTestAccount(d1);
    await d1.prepare("DROP TABLE cloud_environments").run();
    const origin = "http://127.0.0.1:5173";

    const response = await service.fetch("/v1/cloud/usage", {
      headers: {
        Authorization: `Bearer ${account.sessionToken}`,
        Origin: origin,
        "Cf-Ray": "a6f5105508946438-NRT",
      },
    });

    assert.equal(response.status, 500);
    assert.equal(response.headers.get("Access-Control-Allow-Origin"), origin);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.deepEqual(await response.json(), {
      error: "internal_error",
      requestId: "a6f5105508946438-NRT",
    });
  });
});
