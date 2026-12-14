import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { openNodeSqliteStore, runNamespaceMigrations } from "@sigo/sqlite-store";
import { afterEach, describe, expect, it } from "vitest";

import { getCredentialDisplayName } from "../contract.ts";
import { BOTS_TABLE_STUB } from "../infrastructure/bots-table-stub.test-support.ts";
import { MODEL_ACCESS_MIGRATIONS } from "../infrastructure/migrations.ts";
import { createModelAccessService } from "./model-access-service.ts";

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
