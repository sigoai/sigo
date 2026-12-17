import {
  createDaemonRpcServer,
  createDaemonRpcSession,
  DaemonRpcError,
  ModelAccessService,
  StatusCode,
  type DaemonRpcClient,
  type DaemonRpcServer,
} from "@sigo/daemon-protocol";
import { createMemoryCarrierPair, openLocalSession } from "@sigo/secure-channel";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ModelAccessRequestError } from "./proto-model-access-errors.ts";
import {
  connectModelCredential,
  disconnectModelCredential,
  getCredentialBalance,
  getModelAccessOverview,
  getQuotaStatus,
  recheckModelCredential,
  startCodingPlanSignIn,
  updateModelSlots,
} from "./proto-model-access.ts";

const CREDENTIAL = {
  id: "cred_1",
  environmentId: "env-1",
  provider: "anthropic",
  mode: "byok_api",
  keyLast4: "4f2a",
  status: "ok",
  hasCheckedAt: true,
  checkedAt: 100,
  createdAt: 50,
  updatedAt: 100,
};
const SLOT = {
  mode: "byok_api",
  provider: "anthropic",
  modelId: "claude-sonnet-4-6",
  credentialId: "cred_1",
} as const;

describe("model access RPC client", () => {
  let rpc: DaemonRpcClient;
  let server: DaemonRpcServer;
  let close: () => void;

  beforeEach(async () => {
    const [clientCarrier, serverCarrier] = createMemoryCarrierPair();
    const [clientSession, serverSession] = await Promise.all([
      openLocalSession(clientCarrier, "initiator"),
      openLocalSession(serverCarrier, "responder"),
    ]);
    server = createDaemonRpcServer(serverSession);
    ({ rpc } = createDaemonRpcSession({
      open: (options) => clientSession.openStream(options),
      isGateError: () => false,
    }));
    close = () => {
      server.dispose();
      clientSession.close();
      serverSession.close();
    };
  });
  afterEach(() => close());

  it("reads the overview as domain values and omits absent optional fields", async () => {
    server.handleUnary(ModelAccessService.method.getOverview, (req) => ({
      environmentId: "env-1",
      credentials: [{ ...CREDENTIAL, hasCheckedAt: false }],
      botModel: { botId: req.botId, brain: SLOT, routineCheap: SLOT, updatedAt: 7 },
      readiness: { state: "no_model", hasCheckedAt: false },
    }));
    const overview = await getModelAccessOverview(rpc, { botId: "bot_iris" });
    expect(overview).toMatchObject({
      environmentId: "env-1",
      credentials: [{ id: "cred_1", checkedAt: null }],
      botModel: { botId: "bot_iris", brain: SLOT },
      readiness: { state: "no_model", fix: null, checkedAt: null },
      botModels: [],
      quotaWindows: [],
    });
    expect(overview).not.toHaveProperty("codingPlanChoices");
    expect(overview.credentials[0]).not.toHaveProperty("baseUrl");
  });

  it("trims a pasted API key before sending it", async () => {
    const keys: string[] = [];
    server.handleUnary(ModelAccessService.method.connectCredential, (req) => {
      keys.push(req.apiKey);
      return { credential: CREDENTIAL };
    });
    const connected = await connectModelCredential(rpc, {
      provider: "anthropic",
      apiKey: "  sk-ant-key-4f2a\n",
    });
    expect(keys).toEqual(["sk-ant-key-4f2a"]);
    expect(connected.credential.keyLast4).toBe("4f2a");
    expect(connected).not.toHaveProperty("slots");
  });

  it("surfaces a provider failure with its typed code", async () => {
    server.handleUnary(ModelAccessService.method.connectCredential, () => {
      throw new DaemonRpcError(StatusCode.FAILED_PRECONDITION, "out_of_credit", "No credit left.");
    });
    const error = await connectModelCredential(rpc, {
      provider: "anthropic",
      apiKey: "sk-ant-key-4f2a",
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ModelAccessRequestError);
    expect(error).toMatchObject({ code: "out_of_credit" });
  });

  it("sends slot targets and reads back the saved slots", async () => {
    server.handleUnary(ModelAccessService.method.updateSlots, (req) => ({
      slots: {
        botId: req.botId,
        ...(req.brain && { brain: req.brain, routineCheap: req.brain }),
        updatedAt: 9,
      },
      readiness: { state: "ready", hasCheckedAt: true, checkedAt: 9 },
    }));
    await expect(updateModelSlots(rpc, { botId: "bot_iris", brain: SLOT })).resolves.toMatchObject({
      slots: { botId: "bot_iris", brain: SLOT, routineCheap: SLOT },
      readiness: { state: "ready", checkedAt: 9 },
    });
  });

  it("decodes credential checks, balances, removal, quota, and sign-in", async () => {
    server.handleUnary(ModelAccessService.method.recheckCredential, () => ({
      credential: CREDENTIAL,
      ok: false,
      errorCode: "invalid_key",
    }));
    server.handleUnary(ModelAccessService.method.getCredentialBalance, (req) => ({
      credentialId: req.credentialId,
      provider: "openrouter",
      status: "available",
      hasAmount: true,
      amount: 12.4,
      currency: "USD",
      formatted: "$12.40 left",
    }));
    server.handleUnary(ModelAccessService.method.disconnectCredential, (req) => ({
      deleted: true,
      credentialId: req.credentialId,
      updatedBotIds: ["bot_iris"],
    }));
    server.handleUnary(ModelAccessService.method.getQuota, () => ({}));
    server.handleUnary(ModelAccessService.method.startCodingPlanSignIn, () => ({
      terminal: { coreId: "core_1", terminalId: "t-1" },
      command: "claude auth login",
    }));

    await expect(recheckModelCredential(rpc, { credentialId: "cred_1" })).resolves.toMatchObject({
      ok: false,
      errorCode: "invalid_key",
    });
    await expect(getCredentialBalance(rpc, { credentialId: "cred_1" })).resolves.toEqual({
      credentialId: "cred_1",
      provider: "openrouter",
      status: "available",
      amount: 12.4,
      currency: "USD",
      formatted: "$12.40 left",
    });
    await expect(disconnectModelCredential(rpc, { credentialId: "cred_1" })).resolves.toEqual({
      deleted: true,
      credentialId: "cred_1",
      updatedBotIds: ["bot_iris"],
    });
    await expect(getQuotaStatus(rpc)).resolves.toEqual({
      windows: [],
      queuedEvents: [],
      nextWakeAt: null,
    });
    await expect(startCodingPlanSignIn(rpc, { codingPlan: "claude-code" })).resolves.toEqual({
      terminal: { coreId: "core_1", terminalId: "t-1" },
      command: "claude auth login",
    });
  });
});
