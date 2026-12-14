import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { openNodeSqliteStore, runNamespaceMigrations } from "@sigo/sqlite-store";
import { afterEach, describe, expect, it } from "vitest";

import { BOTS_TABLE_STUB } from "../infrastructure/bots-table-stub.test-support.ts";
import { MODEL_ACCESS_MIGRATIONS } from "../infrastructure/migrations.ts";
import {
  anthropicToolOkResponse,
  createConnectFixture,
  openAiToolOkResponse,
} from "./model-access-service.test-support.ts";
import { createModelAccessService } from "./model-access-service.ts";

describe("ModelAccessService.connectCredential real verification (SIGO-803)", () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("verifies and connects all 6 listed providers with a 1-token dummy-tool probe and switches the Bot slot when botId is supplied", async () => {
    const seen: Array<{ readonly url: string; readonly headers: Headers; readonly body: unknown }> =
      [];
    const fixture = createConnectFixture(
      dirs,
      async (input, init) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        const headers = new Headers(init?.headers);
        const body =
          typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : undefined;
        seen.push({ url, headers, body });
        return url.includes("anthropic.com") ? anthropicToolOkResponse() : openAiToolOkResponse();
      },
      { now: () => 1_750_000_000_000 },
    );

    try {
      const cases = [
        {
          provider: "anthropic" as const,
          apiKey: "sk-ant-api03-test-secret-1111",
          expectedUrl: "https://api.anthropic.com/v1/messages",
          expectedModel: "claude-sonnet-4-6",
          expectedLast4: "1111",
          botId: "bot-anth",
        },
        {
          provider: "openai" as const,
          apiKey: "sk-proj-test-secret-2222",
          expectedUrl: "https://api.openai.com/v1/chat/completions",
          expectedModel: "gpt-5",
          expectedLast4: "2222",
          botId: "bot-oai",
        },
        {
          provider: "google" as const,
          apiKey: "AIzaSyTestSecretKey3333",
          expectedUrl: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
          expectedModel: "gemini-2.5-pro",
          expectedLast4: "3333",
          botId: "bot-goog",
        },
        {
          provider: "openrouter" as const,
          apiKey: "sk-or-v1-test-secret-4444",
          expectedUrl: "https://openrouter.ai/api/v1/chat/completions",
          expectedModel: "anthropic/claude-sonnet-4-6",
          expectedLast4: "4444",
          botId: "bot-or",
        },
        {
          provider: "deepseek" as const,
          apiKey: "sk-deepseek-test-secret-5555",
          expectedUrl: "https://api.deepseek.com/v1/chat/completions",
          expectedModel: "deepseek-chat",
          expectedLast4: "5555",
          botId: "bot-ds",
        },
        {
          provider: "kimi" as const,
          apiKey: "sk-kimi-test-secret-6666",
          expectedUrl: "https://api.moonshot.ai/v1/chat/completions",
          expectedModel: "kimi-k2.5",
          expectedLast4: "6666",
          botId: "bot-kimi",
        },
      ];

      for (const item of cases) {
        const result = await fixture.service.connectCredential({
          provider: item.provider,
          apiKey: item.apiKey,
          botId: item.botId,
        });
        expect(result.credential).toMatchObject({
          provider: item.provider,
          mode: "byok_api",
          status: "ok",
          checkedAt: 1_750_000_000_000,
          keyLast4: item.expectedLast4,
        });
        expect(JSON.stringify(result)).not.toContain(item.apiKey);
        expect(result.slots?.brain).toEqual({
          mode: "byok_api",
          provider: item.provider,
          modelId: item.expectedModel,
          credentialId: result.credential.id,
        });
        expect(result.readiness?.state).toBe("ready");
      }

      expect(seen.map((entry) => entry.url)).toEqual(cases.map((item) => item.expectedUrl));
      // Anthropic sends x-api-key + anthropic-version + max_tokens: 1 + dummy tool.
      expect(seen[0]?.headers.get("x-api-key")).toBe("sk-ant-api03-test-secret-1111");
      expect(seen[0]?.headers.get("anthropic-version")).toBe("2023-06-01");
      expect(seen[0]?.body).toMatchObject({
        model: "claude-sonnet-4-6",
        max_tokens: 1,
        tool_choice: { type: "tool", name: "sigo_probe_echo" },
      });
      // Kimi records intl region when international endpoint succeeds.
      const kimiCred = fixture.service.listCredentials().find((c) => c.provider === "kimi");
      expect(kimiCred?.region).toBe("intl");
    } finally {
      fixture.close();
    }
  });

  it("normalizes all 6 error classes and provider-specific responses, saves nothing on failure, and never leaks raw bodies or keys", async () => {
    const secretKey = "sk-ant-super-secret-do-not-leak-9999";
    const rawSecretBody = `RAW_UPSTREAM_DIAGNOSTIC_${secretKey}_INTERNAL_TRACE`;
    let nextResponder: () => Promise<Response> | Response = () =>
      Response.json(
        { type: "error", error: { type: "authentication_error", message: rawSecretBody } },
        { status: 401 },
      );

    const fixture = createConnectFixture(dirs, async () => nextResponder());

    try {
      const scenarios: Array<{
        readonly name: string;
        readonly provider: "anthropic" | "openai" | "google" | "openrouter" | "deepseek" | "kimi";
        readonly expectedCode: string;
        readonly respond: () => Promise<Response> | Response;
      }> = [
        {
          name: "Anthropic 401 invalid_key",
          provider: "anthropic",
          expectedCode: "invalid_key",
          respond: () =>
            Response.json(
              { type: "error", error: { type: "authentication_error", message: rawSecretBody } },
              { status: 401 },
            ),
        },
        {
          name: "Google 400 API_KEY_INVALID -> invalid_key",
          provider: "google",
          expectedCode: "invalid_key",
          respond: () =>
            Response.json(
              {
                error: {
                  code: 400,
                  message: `API key not valid: ${rawSecretBody}`,
                  status: "INVALID_ARGUMENT",
                },
              },
              { status: 400 },
            ),
        },
        {
          name: "OpenAI 429 insufficient_quota -> out_of_credit",
          provider: "openai",
          expectedCode: "out_of_credit",
          respond: () =>
            Response.json(
              {
                error: {
                  type: "insufficient_quota",
                  code: "insufficient_quota",
                  message: `You exceeded your current quota (${rawSecretBody})`,
                },
              },
              { status: 429 },
            ),
        },
        {
          name: "Kimi exceeded_current_quota_error -> out_of_credit",
          provider: "kimi",
          expectedCode: "out_of_credit",
          respond: () =>
            Response.json(
              {
                error: {
                  type: "exceeded_current_quota_error",
                  message: `Your account is suspended (${rawSecretBody})`,
                },
              },
              { status: 429 },
            ),
        },
        {
          name: "Anthropic 400 credit balance is too low -> out_of_credit",
          provider: "anthropic",
          expectedCode: "out_of_credit",
          respond: () =>
            Response.json(
              {
                type: "error",
                error: {
                  type: "invalid_request_error",
                  message: `Your credit balance is too low to access the Anthropic API (${rawSecretBody})`,
                },
              },
              { status: 400 },
            ),
        },
        {
          name: "DeepSeek 402 -> out_of_credit",
          provider: "deepseek",
          expectedCode: "out_of_credit",
          respond: () =>
            Response.json(
              { error: { message: `Insufficient Balance ${rawSecretBody}` } },
              { status: 402 },
            ),
        },
        {
          name: "OpenRouter 402 -> out_of_credit",
          provider: "openrouter",
          expectedCode: "out_of_credit",
          respond: () =>
            Response.json(
              { error: { code: 402, message: `More credits required ${rawSecretBody}` } },
              { status: 402 },
            ),
        },
        {
          name: "Anthropic 429 -> rate_limited",
          provider: "anthropic",
          expectedCode: "rate_limited",
          respond: () =>
            Response.json(
              {
                type: "error",
                error: { type: "rate_limit_error", message: `Rate limited ${rawSecretBody}` },
              },
              { status: 429 },
            ),
        },
        {
          name: "OpenAI 404 model_not_found -> model_unavailable",
          provider: "openai",
          expectedCode: "model_unavailable",
          respond: () =>
            Response.json(
              {
                error: {
                  code: "model_not_found",
                  message: `The model gpt-5 does not exist (${rawSecretBody})`,
                },
              },
              { status: 404 },
            ),
        },
        {
          name: "Anthropic plain text answer without tool_use -> tool_unsupported",
          provider: "anthropic",
          expectedCode: "tool_unsupported",
          respond: () =>
            Response.json({
              id: "msg_no_tool",
              type: "message",
              role: "assistant",
              stop_reason: "end_turn",
              content: [{ type: "text", text: rawSecretBody }],
            }),
        },
        {
          name: "OpenAI plain text answer without tool_calls -> tool_unsupported",
          provider: "openai",
          expectedCode: "tool_unsupported",
          respond: () =>
            Response.json({
              id: "chatcmpl_no_tool",
              choices: [
                {
                  index: 0,
                  finish_reason: "stop",
                  message: { role: "assistant", content: rawSecretBody },
                },
              ],
            }),
        },
        {
          name: "Network failure / timeout -> network_error",
          provider: "anthropic",
          expectedCode: "network_error",
          respond: () => {
            throw new Error(`connect ETIMEDOUT ${rawSecretBody}`);
          },
        },
      ];

      for (const scenario of scenarios) {
        nextResponder = scenario.respond;
        let caught: unknown;
        try {
          await fixture.service.connectCredential({
            provider: scenario.provider,
            apiKey: secretKey,
            botId: "bot-should-not-change",
          });
        } catch (error: unknown) {
          caught = error;
        }
        expect({ scenario: scenario.name, caught }).toMatchObject({
          scenario: scenario.name,
          caught: { error: { code: scenario.expectedCode } },
        });
        const serialized = JSON.stringify(caught);
        expect(serialized).not.toContain("RAW_UPSTREAM_DIAGNOSTIC");
        expect(serialized).not.toContain(secretKey);
      }

      // Nothing was saved and Bot model was never touched.
      expect(fixture.service.listCredentials()).toHaveLength(0);
      expect(fixture.service.getBotModel("bot-should-not-change")).toBeUndefined();
    } finally {
      fixture.close();
    }
  });

  it("Kimi tries intl first, falls back to cn ONLY on invalid_key, and persists working region", async () => {
    const calledUrls: string[] = [];
    let intlStatus = 401;
    let intlBody: Record<string, unknown> = {
      error: { type: "invalid_authentication_error", message: "Invalid Authentication" },
    };

    const fixture = createConnectFixture(dirs, async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      calledUrls.push(url);
      if (url.includes("api.moonshot.ai")) {
        return Response.json(intlBody, { status: intlStatus });
      }
      return openAiToolOkResponse();
    });

    try {
      // Non-invalid_key error (out_of_credit) on intl must NOT fall back to cn.
      intlStatus = 429;
      intlBody = { error: { type: "exceeded_current_quota_error", message: "quota exceeded" } };
      await expect(
        fixture.service.connectCredential({ provider: "kimi", apiKey: "sk-kimi-cn-only-1234" }),
      ).rejects.toMatchObject({ error: { code: "out_of_credit" } });
      expect(calledUrls).toEqual(["https://api.moonshot.ai/v1/chat/completions"]);
      expect(fixture.service.listCredentials()).toHaveLength(0);

      // invalid_key on intl falls back to cn and persists region: "cn".
      calledUrls.length = 0;
      intlStatus = 401;
      intlBody = { error: { type: "invalid_authentication_error", message: "bad key" } };
      const saved = await fixture.service.connectCredential({
        provider: "kimi",
        apiKey: "sk-kimi-cn-only-1234",
      });
      expect(calledUrls).toEqual([
        "https://api.moonshot.ai/v1/chat/completions",
        "https://api.moonshot.cn/v1/chat/completions",
      ]);
      expect(saved.credential.region).toBe("cn");
      expect(saved.credential.status).toBe("ok");
    } finally {
      fixture.close();
    }
  });

  it("connectCredential probes before saving and never leaves half-saved credentials on failure", async () => {
    let calls = 0;
    const fixture = createConnectFixture(dirs, async () => {
      calls += 1;
      return Response.json(
        { type: "error", error: { type: "authentication_error", message: "bad key" } },
        { status: 401 },
      );
    });

    try {
      await expect(
        fixture.service.connectCredential({
          provider: "anthropic",
          apiKey: "sk-ant-invalid-0000",
          modelId: "claude-sonnet-4-6",
        }),
      ).rejects.toMatchObject({ error: { code: "invalid_key" } });
      expect(calls).toBe(1);
      expect(fixture.service.listCredentials()).toHaveLength(0);
    } finally {
      fixture.close();
    }
  });

  it("updateCredentialStatus transitions ok -> invalid_key / out_of_credit -> ok and notifies only on change", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sigo-model-status-"));
    dirs.push(dir);
    const sqlite = openNodeSqliteStore(join(dir, "bots.sqlite"), { privateDir: true });
    runNamespaceMigrations(sqlite, [BOTS_TABLE_STUB, MODEL_ACCESS_MIGRATIONS]);
    let nowMs = 1_750_000_000_000;
    let readinessChanges = 0;
    const service = createModelAccessService({
      sqlite,
      environmentId: "env-status",
      stateDirectory: dir,
      loginShell: { run: async () => "" },
      fetchFn: async () => anthropicToolOkResponse(),
      now: () => nowMs,
      onReadinessInputsChanged: () => {
        readinessChanges += 1;
      },
    });

    try {
      const connected = await service.connectCredential({
        provider: "anthropic",
        apiKey: "sk-ant-status-test-9999",
        botId: "bot-status-1",
      });
      const credId = connected.credential.id;
      readinessChanges = 0;

      // Transition to out_of_credit updates readiness (for both brain and routineCheap slots) and notifies.
      nowMs += 5_000;
      expect(service.updateCredentialStatus(credId, "out_of_credit")).toBe(true);
      expect(readinessChanges).toBe(1);
      expect(service.listCredentials()[0]).toMatchObject({
        id: credId,
        status: "out_of_credit",
        checkedAt: nowMs,
      });
      expect(service.botModelReadiness("bot-status-1")).toMatchObject({
        state: "limit_reached",
        credentialId: credId,
        fix: {
          kind: "add_credit",
          credentialId: credId,
          providerName: "Anthropic",
          billingUrl: "https://console.anthropic.com/settings/billing",
        },
      });
      expect(
        service.resolveBotModel({
          botId: "bot-status-1",
          slot: "routineCheap",
          registeredProviders: new Set([`cred:${credId}`]),
        }),
      ).toMatchObject({
        ok: false,
        error: { error: { kind: "billing_disabled", code: "out_of_credit" } },
      });

      // Repeating the same status does not fire redundant readiness notifications.
      nowMs += 1_000;
      expect(service.updateCredentialStatus(credId, "out_of_credit")).toBe(true);
      expect(readinessChanges).toBe(1);

      // Recovery back to ok restores readiness and fires notification once.
      nowMs += 5_000;
      expect(service.updateCredentialStatus(credId, "ok")).toBe(true);
      expect(readinessChanges).toBe(2);
      expect(service.listCredentials()[0]).toMatchObject({
        id: credId,
        status: "ok",
        checkedAt: nowMs,
      });
      expect(service.botModelReadiness("bot-status-1").state).toBe("ready");

      // Transition to invalid_key marks Key rejected.
      nowMs += 5_000;
      expect(service.updateCredentialStatus(credId, "invalid_key")).toBe(true);
      expect(readinessChanges).toBe(3);
      expect(service.listCredentials()[0]).toMatchObject({
        id: credId,
        status: "invalid_key",
        checkedAt: nowMs,
      });
      expect(service.botModelReadiness("bot-status-1")).toMatchObject({
        state: "credential_rejected",
        fix: { kind: "replace_key", credentialId: credId },
      });

      // Recovery from invalid_key back to ok restores readiness.
      nowMs += 5_000;
      expect(service.updateCredentialStatus(credId, "ok")).toBe(true);
      expect(readinessChanges).toBe(4);
      expect(service.listCredentials()[0]).toMatchObject({
        id: credId,
        status: "ok",
        checkedAt: nowMs,
      });
      expect(service.botModelReadiness("bot-status-1").state).toBe("ready");

      // Missing credential returns false without notifying.
      expect(service.updateCredentialStatus("cred_missing", "invalid_key")).toBe(false);
      expect(readinessChanges).toBe(4);
    } finally {
      service.close();
      sqlite.close();
    }
  });
});
