import {
  AUTH_FAILED_DOMAIN_CODE,
  ConnectorsService,
  createDaemonRpcClient,
  createDaemonRpcServer,
  DaemonRpcError,
  StatusCode,
} from "@sigo/daemon-protocol";
import { createMemoryCarrierPair, openLocalSession } from "@sigo/secure-channel";
import { describe, expect, it } from "vitest";

import { CONNECTOR_API_PATHS } from "../contract.ts";
import {
  callProtoConnectorRoute,
  createProtoConnectorTransport,
  ProtoConnectorRpcError,
} from "./proto-connectors.ts";

describe("proto-connectors client", () => {
  it("roundtrips ConnectorsService RPCs and decodes MCP manifests, drift, and tool execution", async () => {
    const [clientCarrier, serverCarrier] = createMemoryCarrierPair();
    const [clientSession, serverSession] = await Promise.all([
      openLocalSession(clientCarrier, "initiator"),
      openLocalSession(serverCarrier, "responder"),
    ]);
    const server = createDaemonRpcServer(serverSession);
    const rpc = createDaemonRpcClient(clientSession, { acceptServerStreams: false });

    const manifestHash = "a".repeat(64);
    const schemaHash = "b".repeat(64);

    server.handleUnary(ConnectorsService.method.listConnectors, () => ({
      environmentId: "env-proto-1",
      catalog: [
        {
          id: "github",
          name: "GitHub",
          shortCode: "G",
          summary: "Issues and PRs",
          kind: "first_party",
          supportsOauth: true,
          supportsToken: true,
          defaultApiBaseUrl: "https://api.github.com",
          oauthAuthorizeUrl: "https://github.com/login/oauth/authorize",
          oauthTokenUrl: "https://github.com/login/oauth/access_token",
          defaultScopes: ["repo"],
          tools: [
            {
              name: "github_list_issues",
              title: "List issues",
              description: "List repository issues.",
              effect: "read",
              providerAction: "list_issues",
              inputSchemaJson: JSON.stringify({ type: "object", properties: {} }),
            },
          ],
        },
      ],
      connections: [
        {
          id: "conn_mcp_1",
          environmentId: "env-proto-1",
          connectorId: "mcp",
          kind: "mcp",
          displayName: "Docs MCP",
          externalAccountId: "http://127.0.0.1:9000/",
          externalAccountLabel: "http://127.0.0.1:9000/",
          apiBaseUrl: "http://127.0.0.1:9000/",
          scopes: [],
          status: "active",
          hasAuthorizedAt: true,
          authorizedAt: 1_700_000_000_000,
          updatedAt: 1_700_000_000_500,
          mcpServerUrl: "http://127.0.0.1:9000/",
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
          ownWriteAuto: false,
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
      const listed = await callProtoConnectorRoute(rpc, CONNECTOR_API_PATHS.list, {});
      expect(listed).toMatchObject({
        environmentId: "env-proto-1",
        connections: [{ id: "conn_mcp_1", mcpManifest: { manifestHash, hasDrift: false } }],
        grants: [{ botId: "bot_1", connectionId: "conn_mcp_1", level: "read" }],
      });

      const execOk = await callProtoConnectorRoute(rpc, CONNECTOR_API_PATHS.execute, {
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

      const execDrift = await callProtoConnectorRoute(rpc, CONNECTOR_API_PATHS.execute, {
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
      rpc.dispose();
      server.dispose();
      clientSession.close();
      serverSession.close();
    }
  });

  it("maps non-OK RPC trailers into ProtoConnectorRpcError and preserves domain codes", async () => {
    const [clientCarrier, serverCarrier] = createMemoryCarrierPair();
    const serverReady = openLocalSession(serverCarrier, "responder").then((serverSession) => {
      const server = createDaemonRpcServer(serverSession);
      server.handleUnary(ConnectorsService.method.connectConnectorToken, () => {
        throw new DaemonRpcError(StatusCode.UNAUTHENTICATED, AUTH_FAILED_DOMAIN_CODE, "bad token");
      });
      return { server, serverSession };
    });

    const fallback = {
      postJson: () => Promise.resolve({ fallback: true }),
    };
    const transport = createProtoConnectorTransport(() => clientCarrier, fallback);

    try {
      const err = await transport
        .postJson(CONNECTOR_API_PATHS.tokenConnect, {
          connectorId: "github",
          token: "gho_invalid",
        })
        .catch((caught: unknown) => caught);
      expect(err).toBeInstanceOf(ProtoConnectorRpcError);
      expect(err).toMatchObject({ domainCode: AUTH_FAILED_DOMAIN_CODE });
    } finally {
      const { server, serverSession } = await serverReady;
      server.dispose();
      serverSession.close();
    }
  });
});
