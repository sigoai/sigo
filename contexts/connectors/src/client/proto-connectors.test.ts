import {
  ConnectorsService,
  createDaemonRpcServer,
  createDaemonRpcSession,
  DaemonRpcError,
  DOMAIN_CODES,
  StatusCode,
  type DaemonRpcClient,
  type DaemonRpcServer,
} from "@sigo/daemon-protocol";
import { createMemoryCarrierPair, openLocalSession } from "@sigo/secure-channel";
import { describe, expect, it } from "vitest";

import { mcpFrozenToolSchema } from "../contract.ts";
import {
  addMcpServer,
  connectConnectorToken,
  disconnectConnector,
  executeConnectorTool,
  listConnectors,
  pollConnectorDeviceSignIn,
  startConnectorDeviceSignIn,
} from "./proto-connectors.ts";

async function connectRpc(): Promise<{
  readonly rpc: DaemonRpcClient;
  readonly server: DaemonRpcServer;
  close(): void;
}> {
  const [clientCarrier, serverCarrier] = createMemoryCarrierPair();
  const [clientSession, serverSession] = await Promise.all([
    openLocalSession(clientCarrier, "initiator"),
    openLocalSession(serverCarrier, "responder"),
  ]);
  const server = createDaemonRpcServer(serverSession);
  const session = createDaemonRpcSession({
    open: (options) => clientSession.openStream(options),
    isGateError: () => false,
  });
  return {
    rpc: session.rpc,
    server,
    close() {
      server.dispose();
      clientSession.close();
      serverSession.close();
    },
  };
}

describe("proto-connectors client", () => {
  it("says which Bots lost a disconnected service and what is left to do there", async () => {
    const { rpc, server, close } = await connectRpc();
    const ended = { botId: "bot_1", connectionId: "conn_1", level: "write", updatedAt: 5 } as const;
    server.handleUnary(ConnectorsService.method.disconnectConnector, () => ({
      connectionId: "conn_1",
      endedGrants: [ended],
      manualRevocation: { message: "Remove Sigo in the settings of Linear." },
    }));
    expect(await disconnectConnector(rpc, { connectionId: "conn_1" })).toEqual({
      connectionId: "conn_1",
      endedGrants: [ended],
      manualRevocation: { message: "Remove Sigo in the settings of Linear." },
    });
    close();
  });

  it("roundtrips ConnectorsService RPCs and decodes MCP manifests, drift, and tool execution", async () => {
    const { rpc, server, close } = await connectRpc();
    const manifestHash = "a".repeat(64);
    const schemaHash = "b".repeat(64);

    server.handleUnary(ConnectorsService.method.listConnectors, () => ({
      environmentId: "env-proto-1",
      catalog: [
        {
          id: "github",
          name: "GitHub",
          description: "Issues and PRs",
          category: "development",
          mark: "github",
          serverUrl: "https://api.githubcopilot.com/mcp/",
          signIn: ["token"],
          ownWriteTools: ["star_repository"],
        },
      ],
      connections: [
        {
          id: "conn_mcp_1",
          environmentId: "env-proto-1",
          connectorId: "mcp",
          kind: "owner_added",
          displayName: "Docs MCP",
          externalAccountId: "http://127.0.0.1:9000/",
          externalAccountLabel: "http://127.0.0.1:9000/",
          scopes: [],
          status: "active",
          authorizedAt: 1_700_000_000_000,
          updatedAt: 1_700_000_000_500,
          serverUrl: "http://127.0.0.1:9000/",
          mcpManifest: {
            connectionId: "conn_mcp_1",
            serverUrl: "http://127.0.0.1:9000/",
            serverName: "Docs MCP",
            approvedAt: 1_700_000_000_000,
            approvedBy: "local-owner",
            manifestHash,
            lastCheckedAt: 1_700_000_000_500,
            hasDrift: false,
            tools: [
              {
                name: "search_docs",
                description: "Search architecture docs",
                inputSchemaJson: JSON.stringify({ type: "object", properties: {} }),
                schemaHash,
                effect: "read",
                enabled: true,
                drifted: false,
              },
            ],
          },
        },
      ],
      grants: [
        {
          botId: "bot_1",
          connectionId: "conn_mcp_1",
          level: "read",
          updatedAt: 1_700_000_000_500,
        },
      ],
    }));

    server.handleUnary(ConnectorsService.method.executeConnectorTool, (req) => {
      if (req.toolName === "drifted_tool") {
        return {
          ok: false,
          outcome: "drift_blocked",
          code: "mcp_manifest_drifted",
          message: "Tool drifted",
          diff: {
            hasDrift: true,
            items: [
              {
                toolName: "drifted_tool",
                kind: "description_changed",
                frozenDescription: "Old",
                liveDescription: "New",
                frozenSchemaHash: schemaHash,
                liveSchemaHash: schemaHash,
              },
            ],
          },
        };
      }
      return {
        ok: true,
        text: "wrapped output",
        tainted: true,
        effect: "read",
        dataJson: JSON.stringify([{ number: 42 }]),
      };
    });

    try {
      const listed = await listConnectors(rpc);
      expect(listed).toMatchObject({
        environmentId: "env-proto-1",
        catalog: [{ id: "github", signIn: ["token"], ownWriteTools: ["star_repository"] }],
        connections: [
          {
            id: "conn_mcp_1",
            kind: "owner_added",
            serverUrl: "http://127.0.0.1:9000/",
            authorizedAt: 1_700_000_000_000,
            mcpManifest: { manifestHash, hasDrift: false },
          },
        ],
        grants: [{ botId: "bot_1", connectionId: "conn_mcp_1", level: "read" }],
      });

      const execOk = await executeConnectorTool(rpc, {
        botId: "bot_1",
        connectionId: "conn_mcp_1",
        toolName: "search_docs",
        args: { q: "arch" },
      });
      expect(execOk).toEqual({
        ok: true,
        text: "wrapped output",
        tainted: true,
        effect: "read",
        data: [{ number: 42 }],
      });

      const execDrift = await executeConnectorTool(rpc, {
        botId: "bot_1",
        connectionId: "conn_mcp_1",
        toolName: "drifted_tool",
        args: {},
      });
      expect(execDrift).toMatchObject({
        ok: false,
        outcome: "drift_blocked",
        code: "mcp_manifest_drifted",
        diff: { hasDrift: true },
      });
    } finally {
      close();
    }
  });

  it("trims the pasted token and preserves RPC domain errors", async () => {
    const { rpc, server, close } = await connectRpc();
    const tokens: string[] = [];
    server.handleUnary(ConnectorsService.method.connectConnectorToken, (req) => {
      tokens.push(req.token);
      throw new DaemonRpcError(StatusCode.UNAUTHENTICATED, DOMAIN_CODES.AUTH_FAILED, "bad token");
    });
    try {
      await expect(
        connectConnectorToken(rpc, { connectorId: "github", token: " gho_invalid\n" }),
      ).rejects.toMatchObject({ name: "DaemonRpcError", domainCode: DOMAIN_CODES.AUTH_FAILED });
      expect(tokens).toEqual(["gho_invalid"]);
    } finally {
      close();
    }
  });

  it("adds a server by its address, at once or through its sign-in page", async () => {
    const { rpc, server, close } = await connectRpc();
    const asked: unknown[] = [];
    server.handleUnary(ConnectorsService.method.addMcpServer, ({ serverUrl, signIn, botId }) => {
      const way = signIn.case === "token" ? signIn.value.token : signIn.case;
      asked.push([serverUrl, way, botId]);
      if (signIn.case === "discover") {
        return {
          outcome: {
            case: "signIn",
            value: {
              state: "s".repeat(32),
              authorizeUrl: "https://login.example/authorize",
              redirectUri: signIn.value.returnTo,
              expiresAt: 1_700_000_600_000,
            },
          },
        };
      }
      return {
        outcome: {
          case: "added",
          value: {
            connection: {
              id: "conn_wiki",
              environmentId: "env-proto-1",
              connectorId: "mcp",
              kind: "owner_added",
              displayName: "Acme wiki",
              status: "unreviewed",
              updatedAt: 1_700_000_000_000,
            },
          },
        },
      };
    });
    const serverUrl = "https://wiki.example/mcp";
    const returnTo = "https://app.example/oauth/callback";

    const page = await addMcpServer(rpc, { serverUrl, signIn: { method: "discover", returnTo } });
    expect(page).toMatchObject({
      outcome: "sign_in",
      signIn: { authorizeUrl: "https://login.example/authorize", redirectUri: returnTo },
    });
    for (const signIn of [{ method: "token", token: " t0 " }, { method: "none" }] as const) {
      expect(await addMcpServer(rpc, { serverUrl, signIn, botId: "bot_1" })).toMatchObject({
        outcome: "added",
        connection: { id: "conn_wiki", status: "unreviewed" },
      });
    }
    expect(asked).toEqual([
      [serverUrl, "discover", undefined],
      [serverUrl, "t0", "bot_1"],
      [serverUrl, "none", "bot_1"],
    ]);
    close();
  });
});

it("signs in with a device code: the code, the wait, then the connection", async () => {
  const { rpc, server, close } = await connectRpc();
  const code = {
    signInId: "device_1",
    userCode: "WDJB-MJHT",
    verificationUrl: "https://github.com/login/device",
    expiresAt: 1_700_000_900_000,
    retryAfterMs: 5000,
  };
  server.handleUnary(ConnectorsService.method.startConnectorDeviceSignIn, (request) => ({
    ...code,
    signInId: `device_${request.connectorId}`,
  }));
  let polls = 0;
  server.handleUnary(ConnectorsService.method.pollConnectorDeviceSignIn, () => {
    polls += 1;
    if (polls === 1) return { outcome: { case: "waiting", value: { retryAfterMs: 10_000 } } };
    const connection = {
      id: "conn_1",
      environmentId: "env-1",
      connectorId: "github",
      kind: "catalog",
      displayName: "GitHub (zio-314)",
      status: "active",
    };
    return {
      outcome: {
        case: "done",
        value: { connection, grant: { botId: "bot_1", connectionId: "conn_1", level: "write" } },
      },
    };
  });
  try {
    const started = await startConnectorDeviceSignIn(rpc, { connectorId: "github" });
    expect(started).toEqual({ ...code, signInId: "device_github" });
    const poll = () => pollConnectorDeviceSignIn(rpc, { signInId: started.signInId });
    expect(await poll()).toEqual({ status: "waiting", retryAfterMs: 10_000 });
    expect(await poll()).toMatchObject({
      status: "done",
      connection: { id: "conn_1", status: "active" },
      grant: { level: "write" },
    });
  } finally {
    close();
  }
});

it("a drift kind that this client does not know leaves the manifest readable", () => {
  const tool = {
    name: "search_docs",
    description: "",
    inputSchema: {},
    schemaHash: "a".repeat(64),
    effect: "read",
    enabled: false,
    drifted: true,
  };
  expect(mcpFrozenToolSchema.parse({ ...tool, driftKind: "added" }).driftKind).toBe("added");
  expect(mcpFrozenToolSchema.parse({ ...tool, driftKind: "moved" }).driftKind).toBeUndefined();
});
