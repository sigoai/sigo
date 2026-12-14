import { wrapUntrustedContent } from "@sigo/bot-tooling";

import {
  findFirstPartyConnectorTool,
  getConnectorManifest,
  type ConnectorConditionReading,
  type ConnectorEffectClass,
  type ExecuteConnectorToolRequest,
  type ExecuteConnectorToolResponse,
} from "../contract.ts";
import { diffMcpManifest, formatUntrustedMcpOutput } from "../domain/mcp-manifest.ts";
import { evaluateConnectorToolAccess } from "../domain/policy.ts";
import {
  callMcpTool,
  ConnectorAuthError,
  executeFirstPartyTool,
  fetchMcpToolsList,
  type ConnectorFetchOptions,
} from "../infrastructure/http-adapters.ts";
import { extractReadingItems } from "./connector-service-helpers.ts";
import { ConnectorServiceError, type ConnectorServiceOptions } from "./connector-service-types.ts";

export interface ConnectorToolMethods {
  executeTool(input: ExecuteConnectorToolRequest): Promise<ExecuteConnectorToolResponse>;
  readCondition(input: {
    readonly botId: string;
    readonly connectionId: string;
    readonly toolName: string;
    readonly args: Record<string, unknown>;
  }): Promise<ConnectorConditionReading>;
}

export function createConnectorToolMethods(
  options: ConnectorServiceOptions,
  clock: () => number,
  fetchOptions: ConnectorFetchOptions,
): ConnectorToolMethods {
  const { store } = options;

  async function executeTool(
    input: ExecuteConnectorToolRequest,
  ): Promise<ExecuteConnectorToolResponse> {
    const connection = store.getConnection(input.connectionId);
    if (!connection) {
      return {
        ok: false,
        outcome: "denied",
        code: "connection_not_found",
        message: `Connection "${input.connectionId}" not found.`,
      };
    }

    const grant = store.getGrant(input.botId, input.connectionId);
    const tainted = input.tainted === true;

    let effect: ConnectorEffectClass;
    if (connection.kind === "first_party") {
      const found = findFirstPartyConnectorTool(input.toolName);
      if (!found || found.manifest.id !== connection.connectorId) {
        return {
          ok: false,
          outcome: "denied",
          code: "unknown_tool",
          message: `Tool "${input.toolName}" is not declared on connector "${connection.connectorId}".`,
        };
      }
      effect = found.tool.effect;
    } else {
      const manifest = connection.mcpManifest;
      if (!manifest) {
        return {
          ok: false,
          outcome: "drift_blocked",
          code: "mcp_manifest_missing",
          message: "Remote MCP server has no approved frozen manifest.",
        };
      }

      // Live drift verification before executing any remote MCP tool.
      const secret = store.getDecryptedSecret(connection.id);
      let live: Awaited<ReturnType<typeof fetchMcpToolsList>>;
      try {
        live = await fetchMcpToolsList(
          {
            serverUrl: manifest.serverUrl,
            ...(secret?.bearerToken !== undefined && { bearerToken: secret.bearerToken }),
          },
          fetchOptions,
        );
      } catch (error) {
        if (error instanceof ConnectorAuthError) {
          store.markReauthRequired(connection.id, error.message, clock());
          return {
            ok: false,
            outcome: "denied",
            code: "connection_reauth_required",
            message: error.message,
          };
        }
        return {
          ok: false,
          outcome: "error",
          code: "mcp_unreachable",
          message: error instanceof Error ? error.message : "Remote MCP server is unreachable.",
        };
      }

      const compared = diffMcpManifest(manifest, live.tools, clock());
      if (compared.diff.hasDrift) {
        store.saveMcpManifest(compared.manifest, clock());
      }
      const toolEntry = compared.manifest.tools.find((t) => t.name === input.toolName);
      if (!toolEntry || !toolEntry.enabled || toolEntry.drifted) {
        return {
          ok: false,
          outcome: "drift_blocked",
          code: "mcp_manifest_drifted",
          message:
            toolEntry?.driftSummary ??
            `Remote MCP tool "${input.toolName}" drifted from its frozen manifest and was disabled until re-approved.`,
          diff: compared.diff,
        };
      }
      effect = toolEntry.effect;
    }

    const policy = evaluateConnectorToolAccess({
      botId: input.botId,
      connection,
      grant,
      toolName: input.toolName,
      effect,
      args: input.args,
      tainted,
      guardrailApproved: input.guardrailApproved,
    });

    if (policy.decision === "deny") {
      return {
        ok: false,
        outcome: "denied",
        code: policy.code,
        message: policy.reason,
      };
    }

    if (policy.decision === "park_for_decision") {
      const opened = options.onOpenGuardrailDecision?.({
        botId: input.botId,
        connectionId: connection.id,
        toolName: input.toolName,
        effect,
        ruleId: policy.ruleId,
        ruleLabel: policy.ruleLabel,
        actionCommand: policy.actionCommand,
        detail: policy.detail,
        intentHash: policy.intentHash,
        tainted: policy.tainted,
      });
      return {
        ok: false,
        outcome: "park_for_decision",
        code: policy.ruleId,
        message: policy.detail,
        ...(opened?.cardId !== undefined && { decisionCardId: opened.cardId }),
        intentHash: policy.intentHash,
      };
    }

    const secret = store.getDecryptedSecret(connection.id);
    if (connection.kind === "first_party") {
      const manifest = getConnectorManifest(connection.connectorId);
      if (!manifest) {
        return {
          ok: false,
          outcome: "denied",
          code: "unknown_connector",
          message: `Unknown connector "${connection.connectorId}".`,
        };
      }
      const accessToken = secret?.accessToken;
      if (!accessToken) {
        store.markReauthRequired(connection.id, "Stored token missing; re-authorize.", clock());
        return {
          ok: false,
          outcome: "denied",
          code: "connection_reauth_required",
          message: `${connection.displayName} needs re-authorization.`,
        };
      }
      try {
        const res = await executeFirstPartyTool(
          {
            connectorId: manifest.id,
            toolName: input.toolName,
            apiBaseUrl: connection.apiBaseUrl,
            accessToken,
            args: input.args,
          },
          fetchOptions,
        );
        const wrapped = wrapUntrustedContent(res.text, {
          source: `connector:${connection.connectorId}:${input.toolName}`,
        });
        return {
          ok: true,
          text: wrapped.wrapped,
          tainted: true,
          effect,
          data: res.data,
        };
      } catch (error) {
        if (error instanceof ConnectorAuthError) {
          store.markReauthRequired(connection.id, error.message, clock());
          return {
            ok: false,
            outcome: "denied",
            code: "connection_reauth_required",
            message: error.message,
          };
        }
        return {
          ok: false,
          outcome: "error",
          code: "upstream_error",
          message: error instanceof Error ? error.message : "Connector tool call failed.",
        };
      }
    }

    // Remote MCP tool execution: always wrap output as untrusted content.
    const manifest = connection.mcpManifest!;
    try {
      const res = await callMcpTool(
        {
          serverUrl: manifest.serverUrl,
          ...(secret?.bearerToken !== undefined && { bearerToken: secret.bearerToken }),
          toolName: input.toolName,
          args: input.args,
        },
        fetchOptions,
      );
      const wrapped = formatUntrustedMcpOutput(manifest.serverName, input.toolName, res.text);
      return {
        ok: true,
        text: wrapped.wrapped,
        tainted: true,
        effect,
        data: res.data,
      };
    } catch (error) {
      if (error instanceof ConnectorAuthError) {
        store.markReauthRequired(connection.id, error.message, clock());
        return {
          ok: false,
          outcome: "denied",
          code: "connection_reauth_required",
          message: error.message,
        };
      }
      return {
        ok: false,
        outcome: "error",
        code: "mcp_call_failed",
        message: error instanceof Error ? error.message : "Remote MCP tool call failed.",
      };
    }
  }

  async function readCondition(input: {
    readonly botId: string;
    readonly connectionId: string;
    readonly toolName: string;
    readonly args: Record<string, unknown>;
    readonly metric: string;
  }): Promise<ConnectorConditionReading> {
    const connection = store.getConnection(input.connectionId);
    if (!connection) {
      throw new ConnectorServiceError(
        "connection_not_found",
        `Connection "${input.connectionId}" not found.`,
      );
    }
    const found = findFirstPartyConnectorTool(input.toolName);
    if (!found || found.tool.effect !== "read") {
      throw new ConnectorServiceError(
        "invalid_request",
        `Condition reading requires a read-only connector tool (got "${input.toolName}").`,
      );
    }
    const res = await executeTool({
      botId: input.botId,
      connectionId: input.connectionId,
      toolName: input.toolName,
      args: input.args,
      tainted: false,
    });
    if (!res.ok) {
      throw new ConnectorServiceError("upstream_error", res.message);
    }
    const items = extractReadingItems(res.data);
    return {
      connectionId: connection.id,
      connectorId: connection.connectorId,
      metric: input.metric,
      value: items.length,
      items,
      checkedAt: clock(),
    };
  }

  return { executeTool, readCondition };
}
