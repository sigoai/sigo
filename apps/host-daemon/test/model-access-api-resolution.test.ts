import { createBot, getBot, sendBotMessage } from "@sigo/bots/client";
import { botReplyText } from "@sigo/bots/contract";
import {
  connectCustomEndpoint,
  connectModelCredential,
  disconnectModelCredential,
  discoverCustomModels,
  getCredentialBalance,
  getModelAccessOverview,
  recheckModelCredential,
  replaceModelCredential,
  updateModelSlots,
} from "@sigo/model-access/client";
import { codingPlanTarget, getCredentialDisplayName } from "@sigo/model-access/contract";
import { describe, expect, test } from "vitest";

import { codingPlanSelection, createFakeCodingPlan, fakeLoginShell } from "./fake-coding-plan.ts";
import { useModelAccessTestDaemon } from "./model-access-api-fixture.ts";

const { startTestHostDaemon } = useModelAccessTestDaemon();

describe("Bot model resolution through the Host daemon (ADR-0057)", () => {
  test("a Bot that selected a discovered Codex coding plan answers through the coding plan subprocess port", async () => {
    const codingPlan = createFakeCodingPlan({ installed: ["codex"] });
    codingPlan.queueResponses([{ kind: "text", text: "Codex says hello." }]);
    const { botTransport, modelTransport } = await startTestHostDaemon({
      modelAccess: { loginShell: codingPlan.loginShell, cliSubprocess: codingPlan.cliSubprocess },
    });

    const created = await createBot(botTransport, {
      name: "Coder",
      preset: "blank",
      avatar: { seed: 7, tone: 2 },
    });
    // The Bot's chosen model and thinking level reach the coding agent (decision 0137).
    await updateModelSlots(modelTransport, {
      botId: created.bot.id,
      brain: { ...codingPlanTarget("codex"), modelId: "gpt-6-sol", effort: "high" },
    });

    await sendBotMessage(botTransport, {
      botId: created.bot.id,
      text: "Hello Codex",
      operationId: "op-codex-1",
    });

    await expect
      .poll(async () =>
        (await getBot(botTransport, created.bot.id)).items.some(
          (item) =>
            item.kind === "assistant_message" && botReplyText(item.parts) === "Codex says hello.",
        ),
      )
      .toBe(true);
    expect(codingPlan.recordedRequests[0]).toMatchObject({
      adapter: "codex-app-server",
      modelId: "gpt-6-sol",
      effort: "high",
    });
  });

  test("a Bot that selected a coding plan that is not found is refused with Not found and gets no scripted reply", async () => {
    const codingPlan = createFakeCodingPlan({ installed: [] });
    const { botTransport, modelTransport, rawPost } = await startTestHostDaemon({
      modelAccess: { loginShell: codingPlan.loginShell, cliSubprocess: codingPlan.cliSubprocess },
    });

    const created = await createBot(botTransport, {
      name: "Coder",
      preset: "blank",
      avatar: { seed: 8, tone: 2 },
    });
    await updateModelSlots(modelTransport, codingPlanSelection("codex", created.bot.id));
    const assistantBefore = (await getBot(botTransport, created.bot.id)).items.filter(
      (item) => item.kind === "assistant_message",
    ).length;

    const response = await rawPost("/api/bots/message", {
      botId: created.bot.id,
      text: "Hello Codex",
      operationId: "op-codex-missing",
    });
    expect(response.status).toBe(412);
    const body: unknown = await response.json();
    expect(body).toMatchObject({
      error: "model_not_ready",
      modelReadiness: { state: "not_found", codingPlan: "codex", fix: { kind: "install" } },
    });

    // Give a would-be scripted reply time to land, then confirm none did.
    await new Promise((resolve) => setTimeout(resolve, 300));
    const assistantAfter = (await getBot(botTransport, created.bot.id)).items.filter(
      (item) => item.kind === "assistant_message",
    ).length;
    expect(assistantAfter).toBe(assistantBefore);
    expect(codingPlan.recordedRequests).toHaveLength(0);
  });

  test("Hosted is not a Bot model the owner can save: the save is refused and nothing is stored", async () => {
    const codingPlan = createFakeCodingPlan({ installed: [] });
    const { botTransport, modelTransport, rawPost } = await startTestHostDaemon({
      modelAccess: { loginShell: codingPlan.loginShell, cliSubprocess: codingPlan.cliSubprocess },
    });
    const created = await createBot(botTransport, {
      name: "Coder",
      preset: "blank",
      avatar: { seed: 8, tone: 2 },
    });

    const response = await rawPost("/api/models/slots/update", {
      botId: created.bot.id,
      brain: { mode: "hosted", provider: "sigo-hosted", modelId: "sigo-hosted-default" },
    });

    expect(response.status).toBe(400);
    const overview = await getModelAccessOverview(modelTransport, { botId: created.bot.id });
    expect(overview.botModel).toBeUndefined();
    expect(overview.readiness).toMatchObject({ state: "no_model" });
  });

  test("two Bots sharing one credential call the distinct models on their own slots, including non-curated models and Kimi regions", async () => {
    const outboundRequests: Array<{ readonly url: string; readonly model: string }> = [];

    const stubFetch: typeof globalThis.fetch = async (input, init) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const rawBody = typeof init?.body === "string" ? init.body : "{}";
      if (rawBody.includes("sigo_probe_echo")) {
        if (url.includes("api.moonshot.ai")) {
          return Response.json(
            { error: { type: "invalid_authentication_error", message: "cn-only key" } },
            { status: 401 },
          );
        }
        return Response.json({
          choices: [
            {
              finish_reason: "tool_calls",
              message: {
                role: "assistant",
                tool_calls: [
                  {
                    id: "call_probe",
                    type: "function",
                    function: { name: "sigo_probe_echo", arguments: '{"ok":true}' },
                  },
                ],
              },
            },
          ],
        });
      }
      const parsedBody = JSON.parse(rawBody) as { model?: unknown };
      const requestedModel = typeof parsedBody.model === "string" ? parsedBody.model : "unknown";
      outboundRequests.push({ url, model: requestedModel });

      const sse = [
        `data: ${JSON.stringify({
          id: `chatcmpl-${outboundRequests.length}`,
          object: "chat.completion.chunk",
          created: 1700000000,
          model: requestedModel,
          choices: [
            {
              index: 0,
              delta: { role: "assistant", content: `Answered by ${requestedModel}` },
              finish_reason: "stop",
            },
          ],
        })}\n\n`,
        "data: [DONE]\n\n",
      ].join("");
      return new Response(sse, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    };

    const { botTransport, modelTransport } = await startTestHostDaemon({
      modelAccess: {
        loginShell: fakeLoginShell({}),
        fetchFn: stubFetch,
      },
    });

    // Save ONE OpenAI credential on this computer.
    const savedOpenAi = await connectModelCredential(modelTransport, {
      provider: "openai",
      apiKey: "sk-proj-shared-key-9999",
      modelId: "gpt-5",
    });

    // Create two Bots that share `savedOpenAi` with DIFFERENT slot models.
    const botAlpha = await createBot(botTransport, {
      name: "Alpha",
      preset: "blank",
      avatar: { seed: 1, tone: 1 },
    });
    const botBeta = await createBot(botTransport, {
      name: "Beta",
      preset: "blank",
      avatar: { seed: 2, tone: 2 },
    });

    await updateModelSlots(modelTransport, {
      botId: botAlpha.bot.id,
      brain: {
        mode: "byok_api",
        provider: "openai",
        modelId: "gpt-5",
        credentialId: savedOpenAi.credential.id,
      },
    });
    await updateModelSlots(modelTransport, {
      botId: botBeta.bot.id,
      brain: {
        mode: "byok_api",
        provider: "openai",
        modelId: "gpt-5-mini",
        credentialId: savedOpenAi.credential.id,
      },
    });

    await sendBotMessage(botTransport, {
      botId: botAlpha.bot.id,
      text: "Hello Alpha",
      operationId: "op-shared-alpha-1",
    });
    await expect
      .poll(async () =>
        (await getBot(botTransport, botAlpha.bot.id)).items.some(
          (item) =>
            item.kind === "assistant_message" && botReplyText(item.parts) === "Answered by gpt-5",
        ),
      )
      .toBe(true);

    await sendBotMessage(botTransport, {
      botId: botBeta.bot.id,
      text: "Hello Beta",
      operationId: "op-shared-beta-1",
    });
    await expect
      .poll(async () =>
        (await getBot(botTransport, botBeta.bot.id)).items.some(
          (item) =>
            item.kind === "assistant_message" &&
            botReplyText(item.parts) === "Answered by gpt-5-mini",
        ),
      )
      .toBe(true);

    // Switching Bot Beta to a non-curated model ID on the same credential also routes cleanly.
    await updateModelSlots(modelTransport, {
      botId: botBeta.bot.id,
      brain: {
        mode: "byok_api",
        provider: "openai",
        modelId: "o4-mini",
        credentialId: savedOpenAi.credential.id,
      },
    });
    await sendBotMessage(botTransport, {
      botId: botBeta.bot.id,
      text: "Hello Beta switched",
      operationId: "op-shared-beta-2",
    });
    await expect
      .poll(async () =>
        (await getBot(botTransport, botBeta.bot.id)).items.some(
          (item) =>
            item.kind === "assistant_message" && botReplyText(item.parts) === "Answered by o4-mini",
        ),
      )
      .toBe(true);

    // Kimi automatically falls back to its China endpoint when international returns 401.
    const savedKimi = await connectModelCredential(modelTransport, {
      provider: "kimi",
      apiKey: "sk-kimi-cn-key-7777",
      modelId: "kimi-k2.5",
    });
    expect(savedKimi.credential.region).toBe("cn");
    const botKimi = await createBot(botTransport, {
      name: "KimiBot",
      preset: "blank",
      avatar: { seed: 3, tone: 3 },
    });
    await updateModelSlots(modelTransport, {
      botId: botKimi.bot.id,
      brain: {
        mode: "byok_api",
        provider: "kimi",
        modelId: "kimi-k2-turbo-preview",
        credentialId: savedKimi.credential.id,
      },
    });
    await sendBotMessage(botTransport, {
      botId: botKimi.bot.id,
      text: "Hello Kimi",
      operationId: "op-kimi-cn-1",
    });
    await expect
      .poll(async () =>
        (await getBot(botTransport, botKimi.bot.id)).items.some(
          (item) =>
            item.kind === "assistant_message" &&
            botReplyText(item.parts) === "Answered by kimi-k2-turbo-preview",
        ),
      )
      .toBe(true);

    expect(outboundRequests).toEqual([
      { url: "https://api.openai.com/v1/chat/completions", model: "gpt-5" },
      { url: "https://api.openai.com/v1/chat/completions", model: "gpt-5-mini" },
      { url: "https://api.openai.com/v1/chat/completions", model: "o4-mini" },
      { url: "https://api.moonshot.cn/v1/chat/completions", model: "kimi-k2-turbo-preview" },
    ]);
  });

  test("POST /api/models/credentials/connect returns HTTP 422 with sanitized error on failure and saves + switches Bot on success", async () => {
    const validKey = "sk-ant-valid-connect-9876";
    const badKey = "sk-ant-bad-connect-0000";
    const stubFetch: typeof globalThis.fetch = async (_input, init) => {
      const headers = new Headers(init?.headers);
      if (headers.get("x-api-key") !== validKey) {
        return Response.json(
          {
            type: "error",
            error: {
              type: "authentication_error",
              message: `RAW_PROVIDER_BODY_${badKey}`,
            },
          },
          { status: 401 },
        );
      }
      return Response.json({
        id: "msg_probe",
        type: "message",
        role: "assistant",
        stop_reason: "tool_use",
        content: [
          { type: "tool_use", id: "toolu_1", name: "sigo_probe_echo", input: { ok: true } },
        ],
      });
    };

    const { rawPost, botTransport, modelTransport } = await startTestHostDaemon({
      modelAccess: {
        loginShell: fakeLoginShell({}),
        fetchFn: stubFetch,
      },
    });
    const created = await createBot(botTransport, {
      name: "Iris",
      preset: "blank",
      avatar: { seed: 4, tone: 1 },
    });

    // Invalid key -> HTTP 422 (never 401!), sanitized error, nothing saved.
    const failed = await rawPost("/api/models/credentials/connect", {
      provider: "anthropic",
      apiKey: badKey,
      botId: created.bot.id,
    });
    expect(failed.status).toBe(422);
    const failedText = await failed.text();
    expect(failedText).not.toContain("RAW_PROVIDER_BODY");
    expect(failedText).not.toContain(badKey);
    expect(JSON.parse(failedText)).toMatchObject({
      error: "invalid_key",
      normalizedError: { kind: "auth_failed", code: "invalid_key" },
    });
    expect(
      (await getModelAccessOverview(modelTransport, { botId: created.bot.id })).credentials,
    ).toHaveLength(0);

    // Valid key -> HTTP 200, keyLast4 only, Bot switched to recommended model.
    const connected = await connectModelCredential(modelTransport, {
      provider: "anthropic",
      apiKey: validKey,
      botId: created.bot.id,
    });
    expect(connected.credential).toMatchObject({
      provider: "anthropic",
      status: "ok",
      keyLast4: "9876",
    });
    expect(JSON.stringify(connected)).not.toContain(validKey);
    expect(connected.slots?.brain).toMatchObject({
      mode: "byok_api",
      provider: "anthropic",
      modelId: "claude-sonnet-4-6",
      credentialId: connected.credential.id,
    });
    expect(connected.readiness?.state).toBe("ready");
  });

  test("discovers custom models, enforces tool probe, registers Anthropic-compatible custom endpoint (keyless), and answers Bot turns (SIGO-806)", async () => {
    const publicLookup = async () => [{ address: "93.184.216.34", family: 4 }];
    let allowTools = false;
    const turnRequests: Array<{ readonly url: string; readonly model: string }> = [];

    const stubFetch: typeof globalThis.fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const method = init?.method ?? "GET";

      if (method === "GET" && url.endsWith("/models")) {
        return Response.json({
          data: [{ id: "claude-gw-sonnet" }, { id: "claude-gw-haiku" }],
        });
      }

      const rawBody = typeof init?.body === "string" ? init.body : "";
      const parsed = rawBody ? (JSON.parse(rawBody) as { model?: string }) : {};
      const model = parsed.model ?? "unknown";

      if (rawBody.includes("sigo_probe_echo")) {
        if (!allowTools) {
          return Response.json({
            id: "msg_no_tool",
            type: "message",
            role: "assistant",
            stop_reason: "end_turn",
            content: [{ type: "text", text: "No tools supported here" }],
          });
        }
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

      turnRequests.push({ url, model });
      const sse = [
        `event: message_start\ndata: ${JSON.stringify({
          type: "message_start",
          message: {
            id: "msg_custom_1",
            type: "message",
            role: "assistant",
            content: [],
            model,
            stop_reason: null,
            stop_sequence: null,
            usage: { input_tokens: 10, output_tokens: 1 },
          },
        })}\n\n`,
        `event: content_block_start\ndata: ${JSON.stringify({
          type: "content_block_start",
          index: 0,
          content_block: { type: "text", text: "" },
        })}\n\n`,
        `event: content_block_delta\ndata: ${JSON.stringify({
          type: "content_block_delta",
          index: 0,
          delta: { type: "text_delta", text: `Anthropic custom reply from ${model}` },
        })}\n\n`,
        `event: content_block_stop\ndata: ${JSON.stringify({
          type: "content_block_stop",
          index: 0,
        })}\n\n`,
        `event: message_delta\ndata: ${JSON.stringify({
          type: "message_delta",
          delta: { stop_reason: "end_turn", stop_sequence: null },
          usage: { output_tokens: 8 },
        })}\n\n`,
        `event: message_stop\ndata: ${JSON.stringify({ type: "message_stop" })}\n\n`,
      ].join("");
      return new Response(sse, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    };

    const { rawPost, botTransport, modelTransport } = await startTestHostDaemon({
      modelAccess: {
        loginShell: fakeLoginShell({}),
        lookupHost: publicLookup,
        fetchFn: stubFetch,
      },
    });
    const created = await createBot(botTransport, {
      name: "CustomBot",
      preset: "blank",
      avatar: { seed: 5, tone: 2 },
    });

    // 1. Discover models on Anthropic-compatible custom endpoint (with /v1 suffix, keyless).
    const discovered = await discoverCustomModels(modelTransport, {
      baseUrl: "https://anth-gw.example.com/v1",
      protocol: "anthropic-messages",
    });
    expect(discovered).toEqual({
      normalizedBaseUrl: "https://anth-gw.example.com/v1",
      models: ["claude-gw-sonnet", "claude-gw-haiku"],
    });

    // 2. Rejects tool_unsupported with HTTP 422 without saving.
    const rejected = await rawPost("/api/models/credentials/connect-custom", {
      baseUrl: "https://anth-gw.example.com/v1",
      protocol: "anthropic-messages",
      modelId: "claude-gw-sonnet",
      botId: created.bot.id,
    });
    expect(rejected.status).toBe(422);
    expect(await rejected.json()).toMatchObject({ error: "tool_unsupported" });
    expect((await getModelAccessOverview(modelTransport)).credentials).toHaveLength(0);

    // 3. Connects when tool calling passes, registers Anthropic-compatible custom provider, and Bot answers.
    allowTools = true;
    const connected = await connectCustomEndpoint(modelTransport, {
      baseUrl: "https://anth-gw.example.com/v1",
      protocol: "anthropic-messages",
      modelId: "claude-gw-sonnet",
      botId: created.bot.id,
    });
    expect(connected.credential).toMatchObject({
      provider: "custom",
      mode: "custom_https",
      baseUrl: "https://anth-gw.example.com/v1",
      protocol: "anthropic-messages",
      status: "ok",
    });
    expect(getCredentialDisplayName(connected.credential)).toBe("anth-gw.example.com");
    expect(connected.readiness?.state).toBe("ready");

    await sendBotMessage(botTransport, {
      botId: created.bot.id,
      text: "Hello custom Anthropic",
      operationId: "op-custom-anth-1",
    });
    await expect
      .poll(async () =>
        (await getBot(botTransport, created.bot.id)).items.some(
          (item) =>
            item.kind === "assistant_message" &&
            botReplyText(item.parts) === "Anthropic custom reply from claude-gw-sonnet",
        ),
      )
      .toBe(true);

    // Verify /v1 was not double-appended by Anthropic SDK.
    expect(
      turnRequests.map((req) => {
        const parsedUrl = new URL(req.url);
        return { endpoint: `${parsedUrl.origin}${parsedUrl.pathname}`, model: req.model };
      }),
    ).toEqual([{ endpoint: "https://anth-gw.example.com/v1/messages", model: "claude-gw-sonnet" }]);
  });

  test("POST /api/models/credentials/{replace,recheck,disconnect,balance} manage credentials end-to-end (SIGO-805)", async () => {
    const validKeys = new Set(["sk-or-v1-first-1111"]);
    let creditsRemaining = 12.4;
    const stubFetch: typeof globalThis.fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const headers = new Headers(init?.headers);
      const key = (headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
      if (url.endsWith("/credits")) {
        if (!validKeys.has(key)) return Response.json({ error: "unauthorized" }, { status: 401 });
        return Response.json({
          data: { total_credits: 20, total_usage: 20 - creditsRemaining },
        });
      }
      if (!validKeys.has(key)) {
        return Response.json({ error: { code: 401, message: "Invalid key" } }, { status: 401 });
      }
      return Response.json({
        id: "chatcmpl_probe",
        choices: [
          {
            index: 0,
            finish_reason: "tool_calls",
            message: {
              tool_calls: [{ function: { name: "sigo_probe_echo" } }],
            },
          },
        ],
      });
    };

    const { rawPost, botTransport, modelTransport } = await startTestHostDaemon({
      modelAccess: {
        loginShell: fakeLoginShell({}),
        fetchFn: stubFetch,
      },
    });

    const created = await createBot(botTransport, {
      name: "Nova",
      preset: "blank",
      avatar: { seed: 2, tone: 2 },
    });

    const connected = await connectModelCredential(modelTransport, {
      provider: "openrouter",
      apiKey: "sk-or-v1-first-1111",
      botId: created.bot.id,
    });
    const credId = connected.credential.id;

    // Balance endpoint returns live balance.
    const balance = await getCredentialBalance(modelTransport, { credentialId: credId });
    expect(balance).toMatchObject({
      credentialId: credId,
      provider: "openrouter",
      status: "available",
      formatted: "$12.40 left",
    });

    // Replace with invalid key returns HTTP 422 and preserves old key.
    const badReplace = await rawPost("/api/models/credentials/replace", {
      credentialId: credId,
      apiKey: "sk-or-v1-wrong-0000",
    });
    expect(badReplace.status).toBe(422);
    expect((await getModelAccessOverview(modelTransport)).credentials[0]?.keyLast4).toBe("1111");

    // Replace with valid key swaps atomically.
    validKeys.add("sk-or-v1-second-9999");
    creditsRemaining = 5.5;
    const replaced = await replaceModelCredential(modelTransport, {
      credentialId: credId,
      apiKey: "sk-or-v1-second-9999",
    });
    expect(replaced.credential.keyLast4).toBe("9999");
    expect(replaced.credential.status).toBe("ok");

    // Recheck reflects key revocation cleanly.
    validKeys.delete("sk-or-v1-second-9999");
    const rechecked = await recheckModelCredential(modelTransport, { credentialId: credId });
    expect(rechecked).toMatchObject({
      ok: false,
      errorCode: "invalid_key",
      credential: { id: credId, status: "invalid_key" },
    });

    // Disconnect without replacement returns HTTP 409 credential_in_use.
    const blockedDisconnect = await rawPost("/api/models/credentials/disconnect", {
      credentialId: credId,
    });
    expect(blockedDisconnect.status).toBe(409);
    expect(await blockedDisconnect.json()).toMatchObject({ error: "credential_in_use" });

    // Disconnect with replacement rewires Nova and deletes credential atomically.
    const disconnected = await disconnectModelCredential(modelTransport, {
      credentialId: credId,
      replacement: codingPlanTarget("codex"),
    });
    expect(disconnected).toEqual({
      deleted: true,
      credentialId: credId,
      updatedBotIds: [created.bot.id],
    });

    const finalOverview = await getModelAccessOverview(modelTransport, { botId: created.bot.id });
    expect(finalOverview.credentials).toHaveLength(0);
    expect(finalOverview.botModel?.brain.cliKind).toBe("codex");
  });
});
