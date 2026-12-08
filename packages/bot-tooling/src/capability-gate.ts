import { computeIntentHash } from "@sigo/decision-protocol";

import type { AnyBotToolDefinition } from "./tool-pack.ts";

/** Context evaluated by a `CapabilityGate` before executing a Bot tool. */
export interface CapabilityGateRequest {
  readonly botId: string;
  readonly callId: string;
  readonly tool: AnyBotToolDefinition;
  readonly args: unknown;
  readonly tainted: boolean;
  readonly metadata?: Record<string, unknown>;
}

/** Outcome returned by a `CapabilityGate`. */
export type CapabilityGateDecision =
  | { readonly decision: "allow" }
  | { readonly decision: "deny"; readonly code: string; readonly reason: string }
  | {
      readonly decision: "park_for_decision";
      readonly kind: string;
      readonly intentHash: string;
      readonly payload: Record<string, unknown>;
      readonly expiresAt?: number;
    };

/** Individual policy rule evaluated inside a `CapabilityGate`. */
export type CapabilityGateRule = (
  request: CapabilityGateRequest,
) => CapabilityGateDecision | undefined;

/** Composable pre-execution policy gate enforcing Guardrails, taint boundaries, and connector grants. */
export interface CapabilityGate {
  evaluate(request: CapabilityGateRequest): CapabilityGateDecision;
}

/** Compose an ordered list of `CapabilityGateRule`s; fails closed if any rule throws. */
export function createCapabilityGate(rules: readonly CapabilityGateRule[]): CapabilityGate {
  return {
    evaluate(request: CapabilityGateRequest): CapabilityGateDecision {
      for (const rule of rules) {
        try {
          const decision = rule(request);
          if (decision !== undefined && decision.decision !== "allow") {
            return decision;
          }
        } catch (error) {
          const detail = error instanceof Error ? error.message : "Gate rule threw unexpectedly";
          return {
            decision: "deny",
            code: "gate_error",
            reason: `Capability gate failed closed: ${detail}`,
          };
        }
      }
      return { decision: "allow" };
    },
  };
}

/**
 * Policy rule enforcing ADR-0031 / Domain Model: every `external_send` tool call requires a
 * non-delegable `guardrail` DecisionCard unless explicitly pre-approved via metadata.
 */
export function requireGuardrailForExternalSendRule(): CapabilityGateRule {
  return (request: CapabilityGateRequest): CapabilityGateDecision | undefined => {
    if (request.tool.effect !== "external_send") return undefined;
    if (request.metadata?.["guardrailApproved"] === true) return undefined;
    return {
      decision: "park_for_decision",
      kind: "guardrail",
      intentHash: computeIntentHash({
        gate: "external_send",
        botId: request.botId,
        tool: request.tool.name,
        args: request.args,
      }),
      payload: {
        toolName: request.tool.name,
        effect: request.tool.effect,
        args: request.args,
      },
    };
  };
}

/**
 * Policy rule enforcing untrusted taint boundaries: tainted turns cannot silently commit
 * `own_write` operations (e.g., `MEMORY.md` or `SKILL.md` saves) without a DecisionCard.
 */
export function blockTaintedWritesRule(protectedToolNames?: readonly string[]): CapabilityGateRule {
  const protectedSet = protectedToolNames ? new Set(protectedToolNames) : undefined;
  return (request: CapabilityGateRequest): CapabilityGateDecision | undefined => {
    if (!request.tainted) return undefined;
    const isProtected =
      protectedSet !== undefined
        ? protectedSet.has(request.tool.name)
        : request.tool.effect === "own_write";
    if (!isProtected) return undefined;
    return {
      decision: "park_for_decision",
      kind: "guardrail",
      intentHash: computeIntentHash({
        gate: "tainted_write",
        botId: request.botId,
        tool: request.tool.name,
        args: request.args,
      }),
      payload: {
        reason: "tainted_turn_write",
        toolName: request.tool.name,
        args: request.args,
      },
    };
  };
}
