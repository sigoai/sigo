import {
  createDaemonRpcServer,
  createDaemonRpcSession,
  DaemonRpcError,
  ModelAccessService,
  StatusCode,
} from "@sigo/daemon-protocol";
import { connectModelCredential } from "@sigo/model-access/client";
import { extractProviderProbeErrorCode } from "@sigo/model-access/headless";
import { createMemoryCarrierPair, openLocalSession } from "@sigo/secure-channel";
import { afterEach, describe, expect, it, vi } from "vitest";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  vi.unstubAllGlobals();
});

async function connect() {
  const [clientCarrier, serverCarrier] = createMemoryCarrierPair();
  const [client, host] = await Promise.all([
    openLocalSession(clientCarrier, "initiator"),
    openLocalSession(serverCarrier, "responder"),
  ]);
  const server = createDaemonRpcServer(host);
  cleanups.push(() => {
    server.dispose();
    client.close();
    host.close();
  });
  const { rpc } = createDaemonRpcSession({
    open: (options) => client.openStream(options),
    isGateError: () => false,
  });
  return { rpc, server };
}

describe("mobile AddProvider secure-channel transport (ADR-0066 / ADR-0070)", () => {
  it("sends API keys over the Secure channel and never calls the Sigo Service", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const { rpc, server } = await connect();
    const received: object[] = [];
    server.handleUnary(ModelAccessService.method.connectCredential, (request) => {
      received.push(request);
      return {
        credential: {
          id: "cred_anth_1",
          environmentId: "env_local",
          provider: "anthropic",
          mode: "byok_api",
          keyLast4: "4f2a",
          status: "ok",
          hasCheckedAt: true,
          checkedAt: 100,
          protocol: "anthropic-messages",
          createdAt: 100,
          updatedAt: 100,
        },
      };
    });

    const response = await connectModelCredential(rpc, {
      provider: "anthropic",
      apiKey: "sk-ant-api03-secret-never-plaintext-service-4f2a",
      modelId: "claude-sonnet-4-6",
      botId: "bot_iris",
    });

    expect(response.credential).toMatchObject({ keyLast4: "4f2a", status: "ok" });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(received).toMatchObject([
      {
        provider: "anthropic",
        apiKey: "sk-ant-api03-secret-never-plaintext-service-4f2a",
        botId: "bot_iris",
      },
    ]);
  });

  it("keeps the provider probe error code reported by the Host daemon", async () => {
    const { rpc, server } = await connect();
    server.handleUnary(ModelAccessService.method.connectCredential, () => {
      throw new DaemonRpcError(
        StatusCode.FAILED_PRECONDITION,
        "out_of_credit",
        "The provider account is out of credit.",
      );
    });
    const caught = await connectModelCredential(rpc, {
      provider: "anthropic",
      apiKey: "sk-ant-api03-no-credit-4f2a",
    }).catch((error: unknown) => error);
    expect(extractProviderProbeErrorCode(caught)).toBe("out_of_credit");
  });
});
