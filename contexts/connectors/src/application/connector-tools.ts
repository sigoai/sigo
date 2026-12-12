import {
  defineBotTool,
  defineBotToolPack,
  type AnyBotToolDefinition,
  type BotToolContext,
  type BotToolPark,
  type BotToolPack,
  type BotToolResult,
} from "@sigo/bot-tooling";
import { z } from "zod";

import {
  buildConnectServicesSettingPayload,
  FIRST_PARTY_CONNECTOR_MANIFESTS,
  firstPartyConnectorIdSchema,
  type FirstPartyConnectorId,
} from "../contract.ts";
import type { ConnectorService } from "./connector-service.ts";

export const CONNECTOR_TOOL_PACK_NAME = "connectors" as const;

export interface ConnectorToolPackOptions {
  readonly service: ConnectorService;
  /** Optional hook wired in `apps/host-daemon` to open an inline `Connect services` SettingsCard in chat. */
  readonly onOpenConnectServicesCard?:
    | ((input: {
        readonly botId: string;
        readonly payload: ReturnType<typeof buildConnectServicesSettingPayload>;
      }) => { readonly cardId: string } | undefined)
    | undefined;
}

function readWakeDecision(context: BotToolContext): "approve" | "reject" | "expired" | undefined {
  if (!context.wake) return undefined;
  if (context.wake.reason === "expired") return "expired";
  const decision = context.wake.payload?.["decision"];
  if (decision === "approve") return "approve";
  if (decision === "reject") return "reject";
  return undefined;
}

function readWakeNote(context: BotToolContext): string | undefined {
  const note = context.wake?.payload?.["note"];
  return typeof note === "string" && note.trim().length > 0 ? note.trim() : undefined;
}

/**
 * Create the `@sigo/connectors` `BotToolPack` exposing first-party tools (GitHub, Linear, Sentry, Slack),
 * `mcp_call_tool` (for owner-approved, non-drifted remote MCP servers only), and
 * `connectors_open_settings_card` (conversational SettingsCard).
 *
 * By design, NO tool exists to propose or add remote MCP servers autonomously; remote MCP servers
 * are strictly owner-added and reviewed in Bot settings (`Connected services`).
 */
export function createConnectorToolPack(options: ConnectorToolPackOptions): BotToolPack {
  const { service } = options;
  const tools: AnyBotToolDefinition[] = [];

  // Conversational SettingsCard trigger (`settingKind: "connect"`).
  tools.push(
    defineBotTool({
      name: "connectors_open_settings_card",
      description:
        "Show an inline Connect services SettingsCard in the Bot conversation so the user can authorize GitHub, Linear, Sentry, or Slack.",
      effect: "read",
      inputSchema: z.object({
        connectorIds: z.array(firstPartyConnectorIdSchema).min(1).max(4).optional(),
        preset: z.string().max(64).optional(),
      }),
      async execute(input, context): Promise<BotToolResult> {
        const payload = buildConnectServicesSettingPayload({
          ...(input.connectorIds !== undefined && { connectorIds: input.connectorIds }),
          ...(input.preset !== undefined && { preset: input.preset }),
          requestedBy: "conversation",
        });
        const opened = options.onOpenConnectServicesCard?.({
          botId: context.botId,
          payload,
        });
        const names = payload.details.connectorIds.join(", ");
        return {
          text: opened
            ? `Opened Connect services card (${opened.cardId}) for: ${names}.`
            : `Prepared Connect services prompt for: ${names}.`,
        };
      },
    }),
  );

  // First-party connector tools with fixed `EffectClass` (`read`, `own_write`, `external_send`).
  for (const manifest of FIRST_PARTY_CONNECTOR_MANIFESTS) {
    for (const toolDef of manifest.tools) {
      const connectorId: FirstPartyConnectorId = manifest.id;
      tools.push(
        defineBotTool({
          name: toolDef.name,
          description: `[${manifest.name} · ${toolDef.effect}] ${toolDef.description}`,
          effect: toolDef.effect,
          inputSchema: z
            .object({
              connectionId: z.string().min(1).max(128).optional(),
              args: z.record(z.string(), z.unknown()).optional(),
            })
            .passthrough(),
          async execute(rawInput, context): Promise<BotToolResult | BotToolPark> {
            const wakeDecision = readWakeDecision(context);
            if (wakeDecision === "reject") {
              const note = readWakeNote(context);
              return {
                text: note
                  ? `Action declined by user: ${note}`
                  : `Action "${toolDef.name}" was declined by the user.`,
                isError: true,
              };
            }
            if (wakeDecision === "expired") {
              return {
                text: `Approval request for "${toolDef.name}" expired before approval.`,
                isError: true,
              };
            }

            const explicitConnectionId = rawInput.connectionId;
            const resolved = explicitConnectionId
              ? (() => {
                  const conn = service.getConnection(explicitConnectionId);
                  return conn ? { connection: conn } : undefined;
                })()
              : service.findBotConnectionForConnector(context.botId, connectorId);

            if (!resolved) {
              return {
                text: `${manifest.name} is not connected for this Bot. Ask the user to connect ${manifest.name} in Connected services.`,
                isError: true,
              };
            }

            const { connectionId: _ignored, args: nestedArgs, ...flatArgs } = rawInput;
            const toolArgs: Record<string, unknown> = nestedArgs ?? flatArgs;

            const result = await service.executeTool({
              botId: context.botId,
              connectionId: resolved.connection.id,
              toolName: toolDef.name,
              args: toolArgs,
              tainted: context.tainted,
              guardrailApproved: wakeDecision === "approve",
            });

            if (result.ok) {
              return {
                text: result.text,
                tainted: result.tainted,
                details: {
                  connectionId: resolved.connection.id,
                  connectorId,
                  effect: result.effect,
                },
              };
            }

            if (result.outcome === "park_for_decision" && result.intentHash) {
              return {
                kind: "park",
                signalKey: `gate:${result.intentHash}`,
                checkpoint: {
                  connectionId: resolved.connection.id,
                  toolName: toolDef.name,
                  ...(result.decisionCardId !== undefined && {
                    decisionCardId: result.decisionCardId,
                  }),
                },
              };
            }

            return {
              text: `${result.code}: ${result.message}`,
              isError: true,
            };
          },
        }),
      );
    }
  }

  // Owner-added remote MCP tool invocation (enforces frozen manifest + drift detection + untrusted output).
  tools.push(
    defineBotTool({
      name: "mcp_call_tool",
      description:
        "Call an owner-approved, non-drifted tool on an existing remote MCP server added in Connected services.",
      effect: "external_send",
      inputSchema: z.object({
        connectionId: z.string().min(1).max(128),
        toolName: z.string().min(1).max(160),
        args: z.record(z.string(), z.unknown()).default({}),
      }),
      async execute(input, context): Promise<BotToolResult | BotToolPark> {
        const wakeDecision = readWakeDecision(context);
        if (wakeDecision === "reject") {
          const note = readWakeNote(context);
          return {
            text: note
              ? `Remote MCP tool "${input.toolName}" declined by user: ${note}`
              : `Remote MCP tool "${input.toolName}" was declined by the user.`,
            isError: true,
          };
        }
        if (wakeDecision === "expired") {
          return {
            text: `Approval request for remote MCP tool "${input.toolName}" expired.`,
            isError: true,
          };
        }

        const result = await service.executeTool({
          botId: context.botId,
          connectionId: input.connectionId,
          toolName: input.toolName,
          args: input.args,
          tainted: context.tainted,
          guardrailApproved: wakeDecision === "approve",
        });

        if (result.ok) {
          return {
            text: result.text,
            tainted: true,
            details: {
              connectionId: input.connectionId,
              toolName: input.toolName,
              effect: result.effect,
            },
          };
        }

        if (result.outcome === "park_for_decision" && result.intentHash) {
          return {
            kind: "park",
            signalKey: `gate:${result.intentHash}`,
            checkpoint: {
              connectionId: input.connectionId,
              toolName: input.toolName,
              ...(result.decisionCardId !== undefined && {
                decisionCardId: result.decisionCardId,
              }),
            },
          };
        }

        return {
          text: `${result.code}: ${result.message}`,
          isError: true,
        };
      },
    }),
  );

  return defineBotToolPack({
    name: CONNECTOR_TOOL_PACK_NAME,
    description:
      "Authorized external service connectors (GitHub, Linear, Sentry, Slack) and owner-reviewed remote MCP tools.",
    instructions:
      "Use connector tools only when the user has granted access. External sends always require Guardrail approval. Never ask to add unreviewed remote MCP servers autonomously.",
    tools,
  });
}
