import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { openNodeSqliteStore, runNamespaceMigrations } from "@sigo/sqlite-store";
import { afterEach, describe, expect, it } from "vitest";

import {
  getCredentialDisplayName,
  type ConsolidatedWakeBatch,
  type QuotaWindowState,
} from "../contract.ts";
import { BOTS_TABLE_STUB } from "../infrastructure/bots-table-stub.test-support.ts";
import { MODEL_ACCESS_MIGRATIONS } from "../infrastructure/migrations.ts";
import { createModelAccessService } from "./model-access-service.ts";

describe("ModelAccessService & QuotaWindowState anti-storm coalescing", () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("shares environment-scoped QuotaWindowState across Bots, arms one wake timer, and coalesces storms into one consolidated batch per target", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sigo-model-service-"));
    dirs.push(dir);
    const sqlite = openNodeSqliteStore(join(dir, "bots.sqlite"), { privateDir: true });
    runNamespaceMigrations(sqlite, [BOTS_TABLE_STUB, MODEL_ACCESS_MIGRATIONS]);

    let now = 1_700_000_000_000;
    const armedTimers: Array<{ delayMs: number; callback: () => void; cleared: boolean }> = [];
    const exhaustedEvents: QuotaWindowState[] = [];
    const resumedBatches: ConsolidatedWakeBatch[] = [];

    const service = createModelAccessService({
      sqlite,
      environmentId: "env-1",
      stateDirectory: dir,
      loginShell: { run: async () => undefined },
      now: () => now,
      timerScheduler: {
        setTimeout(cb, delayMs) {
          const entry = { delayMs, callback: cb, cleared: false };
          armedTimers.push(entry);
          return entry;
        },
        clearTimeout(handle) {
          const entry = handle as { cleared: boolean };
          entry.cleared = true;
        },
      },
      onQuotaExhausted: (window) => {
        exhaustedEvents.push(window);
      },
      onQuotaResume: async (batches) => {
        resumedBatches.push(...batches);
      },
    });

    try {
      const resetsAt = now + 60_000;

      // Bot A hits quota exhaustion on claude-code subscription.
      const w1 = service.reportQuotaExhausted({
        subscriptionKey: "cli:claude-code",
        resetsAt,
        reason: "5-hour usage limit reached",
        affectedBotIds: ["bot_alpha"],
      });
      expect(w1.status).toBe("exhausted");
      expect(w1.resetsAt).toBe(resetsAt);
      expect(w1.affectedBotIds).toEqual(["bot_alpha"]);
      expect(armedTimers.filter((t) => !t.cleared)).toHaveLength(1);
      expect(service.getNextWakeAt()).toBe(resetsAt);

      // Bot B on the same environment using the same subscription shares the exact same window & single timer.
      const w2 = service.reportQuotaExhausted({
        subscriptionKey: "cli:claude-code",
        resetsAt,
        reason: "5-hour usage limit reached",
        affectedBotIds: ["bot_beta"],
      });
      expect(w2.affectedBotIds).toEqual(["bot_alpha", "bot_beta"]);
      expect(armedTimers.filter((t) => !t.cleared)).toHaveLength(1);
      expect(exhaustedEvents).toHaveLength(2);

      // Enqueue a storm of 5 repeated webhook events for the same (source, entityKey) on bot_alpha task #41,
      // plus 2 events for a different entityKey on bot_alpha task #41, plus 3 routine events on bot_beta.
      for (let i = 1; i <= 5; i += 1) {
        now += 1_000;
        service.enqueueQuotaEvent({
          subscriptionKey: "cli:claude-code",
          botId: "bot_alpha",
          taskId: "task_41",
          source: "github_webhook",
          entityKey: "pr#41",
          payload: { seq: i, status: i === 5 ? "green" : "pending" },
        });
      }
      service.enqueueQuotaEvent({
        subscriptionKey: "cli:claude-code",
        botId: "bot_alpha",
        taskId: "task_41",
        source: "ci_check",
        entityKey: "check:lint",
        payload: { conclusion: "success" },
      });
      for (let i = 1; i <= 3; i += 1) {
        service.enqueueQuotaEvent({
          subscriptionKey: "cli:claude-code",
          botId: "bot_beta",
          routineId: "routine_sentry",
          source: "sentry_webhook",
          entityKey: "issue:SENTRY-99",
          payload: { occurrences: i * 10 },
        });
      }

      const quotaSnap = service.getQuotaSnapshot();
      expect(quotaSnap.queuedEvents).toHaveLength(3); // 3 unique (target, source, entityKey) rows, not 9!
      expect(quotaSnap.windows[0]?.queuedCount).toBe(9);

      // Advance clock to resetsAt and fire the single wake timer.
      now = resetsAt + 1;
      const activeTimer = armedTimers.find((t) => !t.cleared);
      expect(activeTimer).toBeDefined();
      activeTimer!.callback();
      await service.waitForPendingWake();

      // Should have emitted exactly 2 consolidated batches: one for (bot_alpha, task_41) and one for (bot_beta, routine_sentry).
      expect(resumedBatches).toHaveLength(2);
      const alphaBatch = resumedBatches.find((b) => b.botId === "bot_alpha");
      const betaBatch = resumedBatches.find((b) => b.botId === "bot_beta");

      expect(alphaBatch?.taskId).toBe("task_41");
      expect(alphaBatch?.totalEventCount).toBe(6);
      expect(alphaBatch?.events).toHaveLength(2);
      const prEvent = alphaBatch?.events.find((e) => e.entityKey === "pr#41");
      expect(prEvent?.eventCount).toBe(5);
      expect(prEvent?.latestPayload).toEqual({ seq: 5, status: "green" });

      expect(betaBatch?.routineId).toBe("routine_sentry");
      expect(betaBatch?.totalEventCount).toBe(3);
      expect(betaBatch?.events).toHaveLength(1);
      expect(betaBatch?.events[0]?.latestPayload).toEqual({ occurrences: 30 });

      // Window is back to ok and queue is drained.
      expect(service.getQuotaSnapshot().windows[0]?.status).toBe("ok");
      expect(service.getQuotaSnapshot().queuedEvents).toHaveLength(0);
      expect(service.getNextWakeAt()).toBeUndefined();
    } finally {
      service.close();
      sqlite.close();
    }
  });

  it("uses bounded exponential probe backoff when resetsAt is not machine-readable", () => {
    const dir = mkdtempSync(join(tmpdir(), "sigo-model-backoff-"));
    dirs.push(dir);
    const sqlite = openNodeSqliteStore(join(dir, "bots.sqlite"), { privateDir: true });
    runNamespaceMigrations(sqlite, [BOTS_TABLE_STUB, MODEL_ACCESS_MIGRATIONS]);

    const now = 1_700_000_000_000;
    const service = createModelAccessService({
      sqlite,
      environmentId: "env-2",
      stateDirectory: dir,
      loginShell: { run: async () => undefined },
      now: () => now,
      timerScheduler: {
        setTimeout: () => ({}),
        clearTimeout: () => undefined,
      },
    });

    try {
      const first = service.reportQuotaExhausted({
        subscriptionKey: "cli:codex",
        reason: "Usage cap reached",
        affectedBotIds: ["bot_1"],
      });
      expect(first.resetsAt).toBe(now + 60_000);
      expect(first.probeCount).toBe(1);

      const second = service.reportQuotaExhausted({
        subscriptionKey: "cli:codex",
        reason: "Still exhausted",
        affectedBotIds: ["bot_1"],
      });
      expect(second.resetsAt).toBe(now + 120_000);
      expect(second.probeCount).toBe(2);
    } finally {
      service.close();
      sqlite.close();
    }
  });

  it("validates custom HTTPS credentials with SSRF + tool-call probe and updates slots cleanly", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sigo-model-cred-"));
    dirs.push(dir);
    const sqlite = openNodeSqliteStore(join(dir, "bots.sqlite"), { privateDir: true });
    runNamespaceMigrations(sqlite, [BOTS_TABLE_STUB, MODEL_ACCESS_MIGRATIONS]);

    const service = createModelAccessService({
      sqlite,
      environmentId: "env-3",
      stateDirectory: dir,
      loginShell: { run: async () => undefined },
      lookupHost: async () => [{ address: "93.184.216.34", family: 4 }],
      fetchFn: async () =>
        Response.json({
          choices: [
            {
              message: {
                role: "assistant",
                tool_calls: [
                  {
                    id: "call_1",
                    type: "function",
                    function: { name: "sigo_probe_echo", arguments: '{"ping":"ok"}' },
                  },
                ],
              },
            },
          ],
        }),
    });

    try {
      // Rejects HTTP custom endpoint.
      await expect(
        service.connectCustomEndpoint({
          protocol: "openai-completions",
          apiKey: "sk-1234567890",
          baseUrl: "http://api.example.com/v1",
          modelId: "m1",
        }),
      ).rejects.toMatchObject({ error: { kind: "endpoint_rejected" } });

      // Accepts compliant HTTPS custom endpoint.
      const connected = await service.connectCustomEndpoint({
        protocol: "openai-completions",
        apiKey: "sk-custom-secret-9999",
        baseUrl: "https://gateway.example.com/v1",
        modelId: "my-tool-model",
      });
      const saved = connected.credential;
      expect(saved.keyLast4).toBe("9999");
      expect(saved.status).toBe("ok");
      expect(saved.checkedAt).not.toBeNull();

      // A Bot's Routines follow its Bot model unless set on their own.
      const endpoint = {
        mode: "custom_https",
        provider: "custom",
        modelId: "my-tool-model",
        credentialId: saved.id,
      } as const;
      const { slots, readiness } = service.updateSlots({ botId: "bot-1", brain: endpoint });
      expect(slots.routineCheap).toEqual(endpoint);
      expect(readiness).toMatchObject({ state: "ready", credentialId: saved.id });
      const resolved = service.resolveBotModel({
        botId: "bot-1",
        slot: "routineCheap",
        registeredProviders: new Set([`cred:${saved.id}`]),
      });
      expect(resolved).toEqual({
        ok: true,
        model: { provider: `cred:${saved.id}`, modelId: "my-tool-model" },
      });

      // Another Bot has no model of its own: no environment default stands in (ADR-0057).
      expect(
        service.resolveBotModel({
          botId: "bot-2",
          slot: "brain",
          registeredProviders: new Set([`cred:${saved.id}`]),
        }),
      ).toMatchObject({ ok: false, error: { error: { kind: "no_model" } } });
      expect(() => service.updateSlots({ botId: "bot-2", routineCheap: endpoint })).toThrow(
        /Choose a Bot model/,
      );

      // A provider rejecting the key shows as a rejected credential until it is saved again.
      service.markCredentialRejected(saved.id);
      expect(service.botModelReadiness("bot-1")).toMatchObject({
        state: "credential_rejected",
        fix: { kind: "replace_key", credentialId: saved.id },
      });
    } finally {
      service.close();
      sqlite.close();
    }
  });

  it("a Create menu refresh of host runtime discovery is what Bot settings read next", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sigo-model-runtimes-"));
    dirs.push(dir);
    const sqlite = openNodeSqliteStore(join(dir, "bots.sqlite"), { privateDir: true });
    runNamespaceMigrations(sqlite, [BOTS_TABLE_STUB, MODEL_ACCESS_MIGRATIONS]);
    const service = createModelAccessService({
      sqlite,
      environmentId: "env-4",
      stateDirectory: dir,
      loginShell: {
        run: async () =>
          [
            "sigo-host-runtime:codex\t/opt/bin/codex\tready\tcodex-cli 1.0",
            "sigo-host-runtime:opencode\t/opt/bin/opencode\tready\t0.9",
          ].join("\n"),
      },
    });

    try {
      const runtimes = await service.refreshHostRuntimes();

      expect(runtimes?.find((runtime) => runtime.id === "opencode")).toEqual({
        id: "opencode",
        status: "ready",
        executablePath: "/opt/bin/opencode",
      });
      expect(
        service.getOverview().detectedClis.find((agent) => agent.id === "codex"),
      ).toMatchObject({ status: "ready", executablePath: "/opt/bin/codex" });
    } finally {
      service.close();
      sqlite.close();
    }
  });
  it("a fresh refresh does not reuse a probe that read the agent before the caller's change", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sigo-model-fresh-"));
    dirs.push(dir);
    const sqlite = openNodeSqliteStore(join(dir, "bots.sqlite"), { privateDir: true });
    runNamespaceMigrations(sqlite, [BOTS_TABLE_STUB, MODEL_ACCESS_MIGRATIONS]);
    let status = "sign_in_required";
    const pending: Array<() => void> = [];
    const service = createModelAccessService({
      sqlite,
      environmentId: "env-5",
      stateDirectory: dir,
      loginShell: {
        run(): Promise<string> {
          // The probe reads the login status when it starts, then waits like a slow login shell.
          const line = `sigo-host-runtime:codex\t/opt/bin/codex\t${status}\tcodex-cli 1.0`;
          return new Promise((resolve) => pending.push(() => resolve(line)));
        },
      },
    });

    try {
      const stale = service.refreshHostRuntimes();
      status = "ready";
      const fresh = service.refreshHostRuntimes({ fresh: true });
      pending.shift()?.();
      expect((await stale)?.find(({ id }) => id === "codex")?.status).toBe("sign_in_required");
      await expect.poll(() => pending.length).toBe(1);
      pending.shift()?.();
      expect((await fresh)?.find(({ id }) => id === "codex")?.status).toBe("ready");
    } finally {
      service.close();
      sqlite.close();
    }
  });
});

describe("ModelAccessService.connectCredential real verification (SIGO-803)", () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function createFixture(
    fetchFn: typeof globalThis.fetch,
    options?: { readonly now?: () => number },
  ) {
    const dir = mkdtempSync(join(tmpdir(), "sigo-model-connect-"));
    dirs.push(dir);
    const sqlite = openNodeSqliteStore(join(dir, "bots.sqlite"), { privateDir: true });
    runNamespaceMigrations(sqlite, [BOTS_TABLE_STUB, MODEL_ACCESS_MIGRATIONS]);
    const service = createModelAccessService({
      sqlite,
      environmentId: "env-connect",
      stateDirectory: dir,
      loginShell: { run: async () => undefined },
      fetchFn,
      ...(options?.now !== undefined && { now: options.now }),
    });
    return {
      service,
      close() {
        service.close();
        sqlite.close();
      },
    };
  }

  function anthropicToolOkResponse(): Response {
    return Response.json({
      id: "msg_probe_1",
      type: "message",
      role: "assistant",
      stop_reason: "tool_use",
      content: [
        {
          type: "tool_use",
          id: "toolu_probe_1",
          name: "sigo_probe_echo",
          input: { ok: true },
        },
      ],
    });
  }

  function openAiToolOkResponse(): Response {
    return Response.json({
      id: "chatcmpl_probe_1",
      choices: [
        {
          index: 0,
          finish_reason: "tool_calls",
          message: {
            role: "assistant",
            tool_calls: [
              {
                id: "call_probe_1",
                type: "function",
                function: { name: "sigo_probe_echo", arguments: '{"ok":true}' },
              },
            ],
          },
        },
      ],
    });
  }

  it("verifies and connects all 6 listed providers with a 1-token dummy-tool probe and switches the Bot slot when botId is supplied", async () => {
    const seen: Array<{ readonly url: string; readonly headers: Headers; readonly body: unknown }> =
      [];
    const fixture = createFixture(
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

    const fixture = createFixture(async () => nextResponder());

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

    const fixture = createFixture(async (input) => {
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
    const fixture = createFixture(async () => {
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

  it("replaceCredential leaves old key intact on probe failure and swaps atomically on success (SIGO-805)", async () => {
    const validKeys = new Set(["sk-ant-old-key-4f2a"]);
    let now = 1_750_000_000_000;
    const fixture = createFixture(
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
    const fixture = createFixture(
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
    const fixture = createFixture(async () => anthropicToolOkResponse());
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
    const fixture = createFixture(async (input) => {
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

describe("Custom endpoint discovery, tool verification, and multi-endpoint storage (SIGO-806)", () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function createCustomFixture(options: {
    readonly fetchFn: typeof globalThis.fetch;
    readonly lookupHost?: () => Promise<
      readonly { readonly address: string; readonly family: number }[]
    >;
    readonly allowLoopbackForTests?: boolean;
  }) {
    const dir = mkdtempSync(join(tmpdir(), "sigo-custom-endpoint-"));
    dirs.push(dir);
    const sqlite = openNodeSqliteStore(join(dir, "bots.sqlite"), { privateDir: true });
    runNamespaceMigrations(sqlite, [BOTS_TABLE_STUB, MODEL_ACCESS_MIGRATIONS]);
    let now = 1_760_000_000_000;
    const service = createModelAccessService({
      sqlite,
      environmentId: "env-custom",
      stateDirectory: dir,
      loginShell: { run: async () => undefined },
      fetchFn: options.fetchFn,
      lookupHost: options.lookupHost ?? (async () => [{ address: "93.184.216.34", family: 4 }]),
      ...(options.allowLoopbackForTests !== undefined && {
        allowLoopbackForTests: options.allowLoopbackForTests,
      }),
      now: () => {
        now += 10;
        return now;
      },
    });
    return {
      service,
      close() {
        service.close();
        sqlite.close();
      },
    };
  }

  it("discovers models from both OpenAI-compatible and Anthropic-compatible custom endpoints with optional API key", async () => {
    const seenRequests: Array<{
      readonly url: string;
      readonly method: string;
      readonly auth: string | null;
      readonly xApiKey: string | null;
      readonly anthropicVersion: string | null;
    }> = [];

    const fixture = createCustomFixture({
      fetchFn: async (input, init) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        const headers = new Headers(init?.headers);
        seenRequests.push({
          url,
          method: init?.method ?? "GET",
          auth: headers.get("authorization"),
          xApiKey: headers.get("x-api-key"),
          anthropicVersion: headers.get("anthropic-version"),
        });
        if (url.includes("anthropic-gw.example.com")) {
          return Response.json({
            data: [{ id: "claude-gw-sonnet" }, { id: "claude-gw-haiku" }],
          });
        }
        return Response.json({
          data: [{ id: "qwen2.5-coder:32b" }, { id: "llama3.3:70b" }, { id: "qwen2.5-coder:32b" }],
        });
      },
    });

    try {
      // OpenAI-compatible endpoint without API key (optional).
      const openAiModels = await fixture.service.discoverCustomModels({
        baseUrl: "https://ollama.example.com/v1/",
        protocol: "openai-completions",
      });
      expect(openAiModels).toEqual({
        normalizedBaseUrl: "https://ollama.example.com/v1",
        models: ["qwen2.5-coder:32b", "llama3.3:70b"],
      });

      // Anthropic-compatible endpoint with API key.
      const anthropicModels = await fixture.service.discoverCustomModels({
        baseUrl: "https://anthropic-gw.example.com",
        protocol: "anthropic-messages",
        apiKey: "sk-gw-secret-4321",
      });
      expect(anthropicModels).toEqual({
        normalizedBaseUrl: "https://anthropic-gw.example.com",
        models: ["claude-gw-sonnet", "claude-gw-haiku"],
      });

      expect(seenRequests).toEqual([
        {
          url: "https://ollama.example.com/v1/models",
          method: "GET",
          auth: null,
          xApiKey: null,
          anthropicVersion: null,
        },
        {
          url: "https://anthropic-gw.example.com/v1/models",
          method: "GET",
          auth: null,
          xApiKey: "sk-gw-secret-4321",
          anthropicVersion: "2023-06-01",
        },
      ]);
    } finally {
      fixture.close();
    }
  });

  it("enforces SSRF and HTTPS guards on custom endpoint discovery and connection", async () => {
    let fetchCalls = 0;
    const fixture = createCustomFixture({
      fetchFn: async () => {
        fetchCalls += 1;
        return Response.json({ data: [] });
      },
      lookupHost: async (host) =>
        host === "private.example.com"
          ? [{ address: "10.0.0.15", family: 4 }]
          : [{ address: "93.184.216.34", family: 4 }],
    });

    try {
      // Rejects plain HTTP on discovery and connect.
      await expect(
        fixture.service.discoverCustomModels({
          baseUrl: "http://ollama.example.com/v1",
          protocol: "openai-completions",
        }),
      ).rejects.toMatchObject({ error: { kind: "endpoint_rejected", code: "https_required" } });

      await expect(
        fixture.service.connectCustomEndpoint({
          baseUrl: "http://ollama.example.com/v1",
          protocol: "openai-completions",
          modelId: "qwen2.5-coder:32b",
        }),
      ).rejects.toMatchObject({ error: { kind: "endpoint_rejected", code: "https_required" } });

      // Rejects loopback IP and private DNS resolution unless allowLoopbackForTests is set.
      await expect(
        fixture.service.discoverCustomModels({
          baseUrl: "https://127.0.0.1:8443/v1",
          protocol: "openai-completions",
        }),
      ).rejects.toMatchObject({
        error: { kind: "endpoint_rejected", code: "private_ip_rejected" },
      });

      await expect(
        fixture.service.connectCustomEndpoint({
          baseUrl: "https://private.example.com/v1",
          protocol: "anthropic-messages",
          modelId: "claude-gw",
        }),
      ).rejects.toMatchObject({
        error: { kind: "endpoint_rejected", code: "private_ip_rejected" },
      });

      expect(fetchCalls).toBe(0);
      expect(fixture.service.listCredentials()).toHaveLength(0);
    } finally {
      fixture.close();
    }
  });

  it("rejects custom endpoints whose model does not support tool calling without saving", async () => {
    let protocolToFail: "openai" | "anthropic" = "openai";
    const fixture = createCustomFixture({
      fetchFn: async () => {
        if (protocolToFail === "anthropic") {
          return Response.json({
            id: "msg_no_tool",
            type: "message",
            role: "assistant",
            stop_reason: "end_turn",
            content: [{ type: "text", text: "RAW_CUSTOM_TEXT_SECRET" }],
          });
        }
        return Response.json({
          id: "chatcmpl_no_tool",
          choices: [
            {
              index: 0,
              finish_reason: "stop",
              message: { role: "assistant", content: "RAW_CUSTOM_TEXT_SECRET" },
            },
          ],
        });
      },
    });

    try {
      protocolToFail = "openai";
      await expect(
        fixture.service.connectCustomEndpoint({
          baseUrl: "https://llm-a.example.com/v1",
          protocol: "openai-completions",
          modelId: "no-tools-model",
        }),
      ).rejects.toMatchObject({ error: { code: "tool_unsupported" } });

      protocolToFail = "anthropic";
      await expect(
        fixture.service.connectCustomEndpoint({
          baseUrl: "https://llm-b.example.com/v1",
          protocol: "anthropic-messages",
          apiKey: "sk-custom-secret-1111",
          modelId: "no-tools-claude",
        }),
      ).rejects.toMatchObject({ error: { code: "tool_unsupported" } });

      expect(fixture.service.listCredentials()).toHaveLength(0);
    } finally {
      fixture.close();
    }
  });

  it("saves multiple custom endpoints on the same computer with host display names and switches Bot slot", async () => {
    const fixture = createCustomFixture({
      fetchFn: async (input) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (url.endsWith("/messages")) {
          return Response.json({
            id: "msg_probe_ok",
            type: "message",
            role: "assistant",
            stop_reason: "tool_use",
            content: [
              { type: "tool_use", id: "toolu_1", name: "sigo_probe_echo", input: { ok: true } },
            ],
          });
        }
        return Response.json({
          id: "chatcmpl_probe_ok",
          choices: [
            {
              index: 0,
              finish_reason: "tool_calls",
              message: {
                role: "assistant",
                tool_calls: [
                  {
                    id: "call_1",
                    type: "function",
                    function: { name: "sigo_probe_echo", arguments: '{"ok":true}' },
                  },
                ],
              },
            },
          ],
        });
      },
    });

    try {
      // First custom endpoint: OpenAI-compatible, keyless (optional API key omitted).
      const first = await fixture.service.connectCustomEndpoint({
        baseUrl: "https://ollama.example.com/v1",
        protocol: "openai-completions",
        modelId: "qwen2.5-coder:32b",
        botId: "bot-alpha",
      });
      expect(first.credential).toMatchObject({
        provider: "custom",
        mode: "custom_https",
        baseUrl: "https://ollama.example.com/v1",
        protocol: "openai-completions",
        status: "ok",
        keyLast4: "",
      });
      expect(getCredentialDisplayName(first.credential)).toBe("ollama.example.com");
      expect(first.slots?.brain).toMatchObject({
        mode: "custom_https",
        provider: "custom",
        modelId: "qwen2.5-coder:32b",
        credentialId: first.credential.id,
      });
      expect(first.readiness?.state).toBe("ready");
      expect(fixture.service.readDecryptedSecret(first.credential.id)).toBe("");

      // Second custom endpoint on the SAME computer: Anthropic-compatible with API key & port.
      const second = await fixture.service.connectCustomEndpoint({
        baseUrl: "https://gateway.example.com:8443/v1",
        protocol: "anthropic-messages",
        apiKey: "sk-gw-key-9876",
        modelId: "claude-gw-sonnet",
      });
      expect(second.credential).toMatchObject({
        provider: "custom",
        mode: "custom_https",
        baseUrl: "https://gateway.example.com:8443/v1",
        protocol: "anthropic-messages",
        status: "ok",
        keyLast4: "9876",
      });
      expect(getCredentialDisplayName(second.credential)).toBe("gateway.example.com:8443");
      expect(second.credential.id).not.toBe(first.credential.id);
      expect(fixture.service.listCredentials()).toHaveLength(2);

      // Rechecking and replacing a custom endpoint works without credential.modelId (reads Bot slot).
      const rechecked = await fixture.service.recheckCredential({
        credentialId: first.credential.id,
      });
      expect(rechecked.ok).toBe(true);
      expect(rechecked.credential.status).toBe("ok");

      const replaced = await fixture.service.replaceCredential({
        credentialId: second.credential.id,
        apiKey: "sk-gw-key-4321",
        modelId: "claude-gw-sonnet",
      });
      expect(replaced.credential.keyLast4).toBe("4321");
      expect(replaced.credential.status).toBe("ok");
    } finally {
      fixture.close();
    }
  });

  it("preserves model_unavailable when rechecking a custom endpoint whose model was removed", async () => {
    let modelRemoved = false;
    const fixture = createCustomFixture({
      fetchFn: async () => {
        if (modelRemoved) {
          return Response.json(
            {
              error: {
                code: "model_not_found",
                message: "The model `retired-model` does not exist",
              },
            },
            { status: 404 },
          );
        }
        return Response.json({
          id: "chatcmpl_probe_ok",
          choices: [
            {
              index: 0,
              finish_reason: "tool_calls",
              message: {
                role: "assistant",
                tool_calls: [
                  {
                    id: "call_1",
                    type: "function",
                    function: { name: "sigo_probe_echo", arguments: '{"ok":true}' },
                  },
                ],
              },
            },
          ],
        });
      },
    });

    try {
      const connected = await fixture.service.connectCustomEndpoint({
        baseUrl: "https://gateway.example.com/v1",
        protocol: "openai-completions",
        apiKey: "sk-gw-key-1111",
        modelId: "retired-model",
        botId: "bot-custom-recheck",
      });
      modelRemoved = true;

      const rechecked = await fixture.service.recheckCredential({
        credentialId: connected.credential.id,
      });
      expect(rechecked.ok).toBe(false);
      expect(rechecked.errorCode).toBe("model_unavailable");
      expect(rechecked.credential.status).toBe("ok");
    } finally {
      fixture.close();
    }
  });
});
