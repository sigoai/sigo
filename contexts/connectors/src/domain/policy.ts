import type { CapabilityGateDecision, CapabilityGateRule } from "@sigo/bot-tooling";
import { computeIntentHash } from "@sigo/decision-protocol";

import type { ConnectionGrant, ConnectionView, ConnectorEffectClass } from "../contract.ts";

export interface ConnectorPolicyInput {
  readonly botId: string;
  readonly connection: ConnectionView;
  readonly grant: ConnectionGrant | undefined;
  readonly toolName: string;
  readonly effect: ConnectorEffectClass;
  readonly args: unknown;
  readonly tainted: boolean;
  readonly guardrailApproved?: boolean | undefined;
}

export type ConnectorPolicyDecision =
  | { readonly decision: "allow" }
  | { readonly decision: "deny"; readonly code: string; readonly reason: string }
  | {
      readonly decision: "park_for_decision";
      readonly kind: "guardrail";
      readonly ruleId: "external_send" | "tainted_write" | "own_write_approval";
      readonly ruleLabel: string;
      readonly intentHash: string;
      readonly actionCommand: string;
      readonly detail: string;
      readonly tainted: boolean;
    };

function summarizeAction(toolName: string, connection: ConnectionView, args: unknown): string {
  const serialized =
    typeof args === "object" && args !== null ? JSON.stringify(args) : String(args);
  const clipped = serialized.length > 260 ? `${serialized.slice(0, 257)}...` : serialized;
  return `${toolName} on ${connection.displayName} ${clipped}`;
}

/**
 * Evaluate environment `Connection` status, per-Bot `ConnectionGrant`, `EffectClass`,
 * and turn taint before executing any connector tool.
 *
 * Invariants:
 * - `external_send` ALWAYS pauses on a non-delegable `guardrail` DecisionCard unless explicitly approved.
 * - Tainted turns CANNOT execute `own_write` or `external_send` without explicit Guardrail approval.
 * - `off` grants deny all tools; `read` grants deny `own_write` and `external_send`.
 */
export function evaluateConnectorToolAccess(input: ConnectorPolicyInput): ConnectorPolicyDecision {
  if (input.connection.status === "reauth_required") {
    return {
      decision: "deny",
      code: "connection_reauth_required",
      reason: `${input.connection.displayName} needs re-authorization in Connected services.`,
    };
  }
  if (input.connection.status !== "active") {
    return {
      decision: "deny",
      code: "connection_not_active",
      reason: `${input.connection.displayName} is ${input.connection.status}.`,
    };
  }

  const level = input.grant?.level ?? "off";
  if (level === "off") {
    return {
      decision: "deny",
      code: "grant_off",
      reason: `This Bot does not have access to ${input.connection.displayName}.`,
    };
  }

  if (input.effect === "read") {
    return { decision: "allow" };
  }

  if (level === "read") {
    return {
      decision: "deny",
      code: "grant_read_only",
      reason: `This Bot has read-only access to ${input.connection.displayName}; write permission is required for ${input.toolName}.`,
    };
  }

  if (input.effect === "own_write") {
    if (input.guardrailApproved === true) {
      return { decision: "allow" };
    }
    if (input.tainted) {
      return {
        decision: "park_for_decision",
        kind: "guardrail",
        ruleId: "tainted_write",
        ruleLabel: "Tainted turn write requires approval",
        intentHash: computeIntentHash({
          gate: "connector_tainted_write",
          botId: input.botId,
          connectionId: input.connection.id,
          tool: input.toolName,
          args: input.args,
        }),
        actionCommand: summarizeAction(input.toolName, input.connection, input.args),
        detail:
          "This turn processed untrusted external content; connector writes require explicit approval.",
        tainted: true,
      };
    }
    if (!input.grant?.ownWriteAuto) {
      return {
        decision: "park_for_decision",
        kind: "guardrail",
        ruleId: "own_write_approval",
        ruleLabel: "Connector write requires approval",
        intentHash: computeIntentHash({
          gate: "connector_own_write",
          botId: input.botId,
          connectionId: input.connection.id,
          tool: input.toolName,
          args: input.args,
        }),
        actionCommand: summarizeAction(input.toolName, input.connection, input.args),
        detail: `Automatic own-write is off for ${input.connection.displayName}.`,
        tainted: false,
      };
    }
    return { decision: "allow" };
  }

  // `external_send`: ALWAYS requires non-delegable Guardrail approval, and explicitly warns when tainted.
  if (input.guardrailApproved === true) {
    return { decision: "allow" };
  }
  return {
    decision: "park_for_decision",
    kind: "guardrail",
    ruleId: "external_send",
    ruleLabel: input.tainted
      ? "External send blocked during tainted turn"
      : "External send requires human approval",
    intentHash: computeIntentHash({
      gate: "connector_external_send",
      botId: input.botId,
      connectionId: input.connection.id,
      tool: input.toolName,
      args: input.args,
    }),
    actionCommand: summarizeAction(input.toolName, input.connection, input.args),
    detail: input.tainted
      ? "Blocked from unapproved execution during a tainted turn; review the exact payload carefully before approving."
      : "External messages, public comments, and PR merges always require your explicit approval.",
    tainted: input.tainted,
  };
}

/**
 * Create a `CapabilityGateRule` enforcing connector grants and `EffectClass` before Pi invokes
 * any connector tool (defense-in-depth alongside `ConnectorService.executeTool`).
 */
export function createConnectorCapabilityGateRule(options: {
  readonly resolveConnection: (
    botId: string,
    toolName: string,
    args: unknown,
  ) =>
    | { readonly connection: ConnectionView; readonly grant: ConnectionGrant | undefined }
    | undefined;
}): CapabilityGateRule {
  return (request): CapabilityGateDecision | undefined => {
    const resolved = options.resolveConnection(request.botId, request.tool.name, request.args);
    if (!resolved) return undefined;
    const effect: ConnectorEffectClass =
      request.tool.effect === "read"
        ? "read"
        : request.tool.effect === "own_write"
          ? "own_write"
          : "external_send";
    const decision = evaluateConnectorToolAccess({
      botId: request.botId,
      connection: resolved.connection,
      grant: resolved.grant,
      toolName: request.tool.name,
      effect,
      args: request.args,
      tainted: request.tainted,
      guardrailApproved: request.metadata?.["guardrailApproved"] === true,
    });
    if (decision.decision === "allow") return undefined;
    if (decision.decision === "deny") {
      return { decision: "deny", code: decision.code, reason: decision.reason };
    }
    return {
      decision: "park_for_decision",
      kind: decision.kind,
      intentHash: decision.intentHash,
      payload: {
        ruleId: decision.ruleId,
        ruleLabel: decision.ruleLabel,
        actionCommand: decision.actionCommand,
        detail: decision.detail,
        toolName: request.tool.name,
        connectionId: resolved.connection.id,
        effect,
        tainted: decision.tainted,
      },
    };
  };
}
