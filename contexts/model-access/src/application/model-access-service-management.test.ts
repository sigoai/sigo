import { rmSync } from "node:fs";

import { afterEach, describe, expect, it } from "vitest";

import {
  anthropicToolOkResponse,
  createConnectFixture,
  openAiToolOkResponse,
} from "./model-access-service.test-support.ts";

describe("ModelAccessService credential management (SIGO-805)", () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("replaceCredential leaves old key intact on probe failure and swaps atomically on success (SIGO-805)", async () => {
    const validKeys = new Set(["sk-ant-old-key-4f2a"]);
    let now = 1_750_000_000_000;
    const fixture = createConnectFixture(
      dirs,
      async (_input, init) => {
        const headers = new Headers(init?.headers);
        const key = headers.get("x-api-key") ?? "";
        if (!validKeys.has(key)) {
          return Response.json(
            { type: "error", error: { type: "authentication_error", message: "bad key" } },
            { status: 401 },
          );
        }
        return anthropicToolOkResponse();
      },
      { now: () => now },
    );

    try {
      const connected = await fixture.service.connectCredential({
        provider: "anthropic",
        apiKey: "sk-ant-old-key-4f2a",
      });
      const credId = connected.credential.id;

      // Replace with invalid key: must fail with invalid_key and keep old key completely intact.
      now += 60_000;
      await expect(
        fixture.service.replaceCredential({
          credentialId: credId,
          apiKey: "sk-ant-bad-new-0000",
        }),
      ).rejects.toMatchObject({ error: { code: "invalid_key" } });

      expect(fixture.service.readDecryptedSecret(credId)).toBe("sk-ant-old-key-4f2a");
      expect(fixture.service.store.getCredential(credId)).toMatchObject({
        keyLast4: "4f2a",
        status: "ok",
        checkedAt: 1_750_000_000_000,
      });

      // Replace with valid key: atomically updates secret, keyLast4, status, checkedAt.
      validKeys.add("sk-ant-new-key-9e8b");
      now += 60_000;
      const replaced = await fixture.service.replaceCredential({
        credentialId: credId,
        apiKey: "sk-ant-new-key-9e8b",
      });

      expect(replaced.credential).toMatchObject({
        id: credId,
        provider: "anthropic",
        keyLast4: "9e8b",
        status: "ok",
        checkedAt: now,
      });
      expect(fixture.service.readDecryptedSecret(credId)).toBe("sk-ant-new-key-9e8b");
    } finally {
      fixture.close();
    }
  });

  it("recheckCredential re-probes stored credential and updates status and checkedAt (SIGO-805)", async () => {
    let probeOutcome: "ok" | "invalid_key" | "out_of_credit" = "ok";
    let now = 1_750_000_000_000;
    const fixture = createConnectFixture(
      dirs,
      async () => {
        if (probeOutcome === "invalid_key") {
          return Response.json(
            { type: "error", error: { type: "authentication_error", message: "revoked" } },
            { status: 401 },
          );
        }
        if (probeOutcome === "out_of_credit") {
          return Response.json(
            {
              type: "error",
              error: {
                type: "invalid_request_error",
                message: "Your credit balance is too low to access the API.",
              },
            },
            { status: 400 },
          );
        }
        return anthropicToolOkResponse();
      },
      { now: () => now },
    );

    try {
      const { credential } = await fixture.service.connectCredential({
        provider: "anthropic",
        apiKey: "sk-ant-recheck-4f2a",
      });

      // Key gets revoked -> recheck marks invalid_key and updates checkedAt.
      probeOutcome = "invalid_key";
      now += 120_000;
      const rejected = await fixture.service.recheckCredential({ credentialId: credential.id });
      expect(rejected).toMatchObject({
        ok: false,
        errorCode: "invalid_key",
        credential: {
          id: credential.id,
          status: "invalid_key",
          checkedAt: now,
        },
      });

      // Key is out of credit -> recheck marks out_of_credit.
      probeOutcome = "out_of_credit";
      now += 60_000;
      const noCredit = await fixture.service.recheckCredential({ credentialId: credential.id });
      expect(noCredit).toMatchObject({
        ok: false,
        errorCode: "out_of_credit",
        credential: {
          id: credential.id,
          status: "out_of_credit",
          checkedAt: now,
        },
      });

      // Key recovers -> recheck restores ok.
      probeOutcome = "ok";
      now += 60_000;
      const recovered = await fixture.service.recheckCredential({ credentialId: credential.id });
      expect(recovered).toMatchObject({
        ok: true,
        credential: {
          id: credential.id,
          status: "ok",
          checkedAt: now,
        },
      });
    } finally {
      fixture.close();
    }
  });

  it("disconnectCredential rejects credential_in_use without replacement and atomically rewires Bots + deletes key with replacement (SIGO-805)", async () => {
    const fixture = createConnectFixture(dirs, async () => anthropicToolOkResponse());
    try {
      const { credential } = await fixture.service.connectCredential({
        provider: "anthropic",
        apiKey: "sk-ant-disconnect-4f2a",
        botId: "bot-iris",
      });
      fixture.service.updateSlots({
        botId: "bot-atlas",
        brain: {
          mode: "byok_api",
          provider: "anthropic",
          modelId: "claude-opus-4-6",
          credentialId: credential.id,
        },
      });

      // Overview exposes botModels so Models page & Manage know which Bots use this credential.
      const overview = fixture.service.getOverview();
      expect(overview.botModels?.map((m) => m.botId).sort()).toEqual(["bot-atlas", "bot-iris"]);

      // Disconnecting without a replacement when Bots use it throws credential_in_use and keeps DB intact.
      expect(() =>
        fixture.service.disconnectCredential({ credentialId: credential.id }),
      ).toThrowError(
        expect.objectContaining({
          error: expect.objectContaining({ code: "credential_in_use" }),
        }),
      );
      expect(fixture.service.listCredentials()).toHaveLength(1);
      expect(fixture.service.getBotModel("bot-iris")?.brain.credentialId).toBe(credential.id);

      // Disconnecting with a replacement atomically switches both Bots and deletes the credential.
      const replacement = {
        mode: "subscription_cli" as const,
        provider: "codex-app-server",
        modelId: "gpt-5-codex",
        cliKind: "codex" as const,
      };
      const result = fixture.service.disconnectCredential({
        credentialId: credential.id,
        replacement,
      });
      expect(result).toEqual({
        deleted: true,
        credentialId: credential.id,
        updatedBotIds: ["bot-atlas", "bot-iris"],
      });
      expect(fixture.service.listCredentials()).toHaveLength(0);
      expect(fixture.service.getBotModel("bot-iris")?.brain).toEqual(replacement);
      expect(fixture.service.getBotModel("bot-atlas")?.brain).toEqual(replacement);
    } finally {
      fixture.close();
    }
  });

  it("getCredentialBalance fetches live balance without persisting it (SIGO-805)", async () => {
    const fixture = createConnectFixture(dirs, async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith("/credits")) {
        return Response.json({ data: { total_credits: 25, total_usage: 12.6 } });
      }
      return openAiToolOkResponse();
    });
    try {
      const { credential } = await fixture.service.connectCredential({
        provider: "openrouter",
        apiKey: "sk-or-v1-live-balance-91d0",
      });
      const balance = await fixture.service.getCredentialBalance({ credentialId: credential.id });
      expect(balance).toEqual({
        credentialId: credential.id,
        provider: "openrouter",
        status: "available",
        amount: 12.4,
        currency: "USD",
        formatted: "$12.40 left",
      });
    } finally {
      fixture.close();
    }
  });
});
