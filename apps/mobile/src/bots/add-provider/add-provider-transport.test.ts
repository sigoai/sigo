import { connectModelCredential, ModelAccessRequestError } from "@sigo/model-access/client";
import { extractProviderProbeErrorCode } from "@sigo/model-access/headless";
import { describe, expect, it, vi } from "vitest";

import { createMobileBotTransport } from "../../environment-api.ts";
import type { EnvironmentConnection, EnvironmentReply } from "../../environment/connection.ts";

function jsonReply(status: number, body: object): EnvironmentReply {
  return {
    status,
    async *chunks() {
      yield new TextEncoder().encode(JSON.stringify(body));
    },
    async discard() {},
  };
}

describe("mobile AddProvider secure-channel transport (ADR-0066 / ADR-0070)", () => {
  it("sends API keys exclusively over the E2E EnvironmentConnection channel with a bots DPoP proof and never calls Sigo Service fetch", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    const dispatched: Array<{ path: string; body: object }> = [];
    const environment: EnvironmentConnection = {
      id: "env_local",
      device: async () => ({
        key: { kty: "EC", crv: "P-256", x: "x".repeat(43), y: "y".repeat(43) },
        sign: async () => new Uint8Array(64),
      }),
      post: async (path, body) => {
        dispatched.push({ path, body });
        if (path === "/api/challenge") {
          return jsonReply(200, { challenge: "c".repeat(43) });
        }
        return jsonReply(200, {
          credential: {
            id: "cred_anth_1",
            environmentId: "env_local",
            label: "Anthropic",
            provider: "anthropic",
            mode: "byok_api",
            modelId: "claude-sonnet-4-6",
            keyHint: "sk-a...4f2a",
            keyLast4: "4f2a",
            status: "ok",
            checkedAt: 100,
            protocol: "anthropic-messages",
            verifiedAt: 100,
            createdAt: 100,
            updatedAt: 100,
          },
        });
      },
      lease: () => ({ session: null, post: environment.post }),
      join: async () => undefined,
    };

    try {
      const transport = createMobileBotTransport(environment);
      const response = await connectModelCredential(transport, {
        provider: "anthropic",
        apiKey: "sk-ant-api03-secret-never-plaintext-service-4f2a",
        modelId: "claude-sonnet-4-6",
        botId: "bot_iris",
      });

      expect(response.credential.keyLast4).toBe("4f2a");
      expect(response.credential.status).toBe("ok");
      // Sigo Service HTTP fetch is never invoked; all traffic stays on the E2E encrypted EnvironmentConnection.
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(dispatched.map((call) => call.path)).toEqual([
        "/api/challenge",
        "/api/models/credentials/connect",
      ]);

      const connectBody = dispatched[1]?.body as Record<string, unknown>;
      expect(connectBody["provider"]).toBe("anthropic");
      expect(connectBody["apiKey"]).toBe("sk-ant-api03-secret-never-plaintext-service-4f2a");
      expect(connectBody["botId"]).toBe("bot_iris");
      expect(connectBody["challenge"]).toBe("c".repeat(43));
      expect(typeof connectBody["signature"]).toBe("string");
      expect(connectBody["key"]).toMatchObject({ kty: "EC", crv: "P-256" });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("maps HTTP 422 provider probe errors over the secure channel into structured ModelAccessRequestError", async () => {
    const environment: EnvironmentConnection = {
      id: "env_local",
      device: async () => ({
        key: { kty: "EC", crv: "P-256", x: "x".repeat(43), y: "y".repeat(43) },
        sign: async () => new Uint8Array(64),
      }),
      post: async (path) => {
        if (path === "/api/challenge") {
          return jsonReply(200, { challenge: "c".repeat(43) });
        }
        return jsonReply(422, {
          error: "out_of_credit",
          message: "The provider account is out of credit.",
          normalizedError: {
            kind: "quota_exhausted",
            code: "out_of_credit",
            message: "The provider account is out of credit.",
            retryable: false,
          },
        });
      },
      lease: () => ({ session: null, post: environment.post }),
      join: async () => undefined,
    };

    const transport = createMobileBotTransport(environment);
    let caught: unknown;
    try {
      await connectModelCredential(transport, {
        provider: "anthropic",
        apiKey: "sk-ant-api03-no-credit-4f2a",
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(ModelAccessRequestError);
    expect(extractProviderProbeErrorCode(caught)).toBe("out_of_credit");
  });
});
