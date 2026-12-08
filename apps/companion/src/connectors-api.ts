import { randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

import type { BrainEnginePort, CapabilityGate } from "@sigo/bot-tooling";
import type { BotSummary } from "@sigo/bots/contract";
import type {
  BotService,
  DefaultBotResponderRequest,
  DefaultBotResponderStep,
} from "@sigo/bots/server";
import {
  approveMcpDriftRequestSchema,
  buildConnectServicesSettingPayload,
  completeConnectorOAuthRequestSchema,
  connectConnectorTokenRequestSchema,
  CONNECTOR_API_PATHS,
  disconnectConnectorRequestSchema,
  executeConnectorToolRequestSchema,
  inspectMcpServerRequestSchema,
  listConnectorsRequestSchema,
  refreshMcpServerRequestSchema,
  removeMcpServerRequestSchema,
  saveMcpServerRequestSchema,
  setConnectionGrantRequestSchema,
  startConnectorOAuthRequestSchema,
  type FirstPartyConnectorId,
} from "@sigo/connectors/contract";
import { ConnectorServiceError, type OpenConnectorGuardrailInput } from "@sigo/connectors/server";

import type { ApiOptions, ApiRoute } from "./api-context.ts";
import { createBotScopeRoute } from "./bot-route-auth.ts";
import { reject, send } from "./http-io.ts";

function handleConnectorError(response: ServerResponse, error: unknown): void {
  if (error instanceof ConnectorServiceError) {
    if (error.code === "connection_not_found") return reject(response, 404, error.code);
    if (error.code === "auth_failed") return reject(response, 401, error.code);
    if (error.code === "manifest_changed_during_review") return reject(response, 409, error.code);
    if (error.code === "upstream_error") return reject(response, 502, error.code);
    return reject(response, 400, error.code);
  }
  throw error;
}

function connectorRoute(
  action: (
    request: IncomingMessage,
    response: ServerResponse,
    options: ApiOptions,
    body: unknown,
    actorLabel: string,
  ) => Promise<void>,
): ApiRoute {
  return createBotScopeRoute((request, response, options, body, access) =>
    action(request, response, options, body, access.actorLabel),
  );
}

/** Companion API routes for `@sigo/connectors` (`Connected services`, PKCE OAuth, grants, and frozen-manifest MCP). */
export const CONNECTOR_ROUTES: Readonly<Record<string, ApiRoute>> = {
  [CONNECTOR_API_PATHS.list]: connectorRoute(async (_req, res, options, body) => {
    const parsed = listConnectorsRequestSchema.safeParse(body ?? {});
    if (!parsed.success) return reject(res, 400, "invalid_request");
    return send(res, 200, options.connectors.listConnectors(parsed.data.botId));
  }),

  [CONNECTOR_API_PATHS.oauthStart]: connectorRoute(async (_req, res, options, body) => {
    const parsed = startConnectorOAuthRequestSchema.safeParse(body);
    if (!parsed.success) return reject(res, 400, "invalid_request");
    try {
      return send(res, 200, options.connectors.startOAuth(parsed.data));
    } catch (error) {
      return handleConnectorError(res, error);
    }
  }),

  [CONNECTOR_API_PATHS.oauthComplete]: connectorRoute(async (_req, res, options, body) => {
    const parsed = completeConnectorOAuthRequestSchema.safeParse(body);
    if (!parsed.success) return reject(res, 400, "invalid_request");
    try {
      return send(res, 200, await options.connectors.completeOAuth(parsed.data));
    } catch (error) {
      return handleConnectorError(res, error);
    }
  }),

  [CONNECTOR_API_PATHS.tokenConnect]: connectorRoute(async (_req, res, options, body) => {
    const parsed = connectConnectorTokenRequestSchema.safeParse(body);
    if (!parsed.success) return reject(res, 400, "invalid_request");
    try {
      return send(res, 200, await options.connectors.connectWithToken(parsed.data));
    } catch (error) {
      return handleConnectorError(res, error);
    }
  }),

  [CONNECTOR_API_PATHS.disconnect]: connectorRoute(async (_req, res, options, body) => {
    const parsed = disconnectConnectorRequestSchema.safeParse(body);
    if (!parsed.success) return reject(res, 400, "invalid_request");
    const result = options.connectors.disconnectConnection(parsed.data.connectionId);
    if (!result) return reject(res, 404, "connection_not_found");
    return send(res, 200, result);
  }),

  [CONNECTOR_API_PATHS.setGrant]: connectorRoute(async (_req, res, options, body) => {
    const parsed = setConnectionGrantRequestSchema.safeParse(body);
    if (!parsed.success) return reject(res, 400, "invalid_request");
    try {
      return send(res, 200, options.connectors.setGrant(parsed.data));
    } catch (error) {
      return handleConnectorError(res, error);
    }
  }),

  [CONNECTOR_API_PATHS.mcpInspect]: connectorRoute(async (_req, res, options, body) => {
    const parsed = inspectMcpServerRequestSchema.safeParse(body);
    if (!parsed.success) return reject(res, 400, "invalid_request");
    try {
      return send(res, 200, await options.connectors.inspectMcpServer(parsed.data));
    } catch (error) {
      return handleConnectorError(res, error);
    }
  }),

  [CONNECTOR_API_PATHS.mcpSave]: connectorRoute(async (_req, res, options, body, actorLabel) => {
    const parsed = saveMcpServerRequestSchema.safeParse(body);
    if (!parsed.success) return reject(res, 400, "invalid_request");
    try {
      return send(res, 200, await options.connectors.saveMcpServer(parsed.data, actorLabel));
    } catch (error) {
      return handleConnectorError(res, error);
    }
  }),

  [CONNECTOR_API_PATHS.mcpRefresh]: connectorRoute(async (_req, res, options, body) => {
    const parsed = refreshMcpServerRequestSchema.safeParse(body);
    if (!parsed.success) return reject(res, 400, "invalid_request");
    try {
      return send(res, 200, await options.connectors.refreshMcpServer(parsed.data.connectionId));
    } catch (error) {
      return handleConnectorError(res, error);
    }
  }),

  [CONNECTOR_API_PATHS.mcpApproveDrift]: connectorRoute(
    async (_req, res, options, body, actorLabel) => {
      const parsed = approveMcpDriftRequestSchema.safeParse(body);
      if (!parsed.success) return reject(res, 400, "invalid_request");
      try {
        return send(res, 200, await options.connectors.approveMcpDrift(parsed.data, actorLabel));
      } catch (error) {
        return handleConnectorError(res, error);
      }
    },
  ),

  [CONNECTOR_API_PATHS.mcpRemove]: connectorRoute(async (_req, res, options, body) => {
    const parsed = removeMcpServerRequestSchema.safeParse(body);
    if (!parsed.success) return reject(res, 400, "invalid_request");
    const removed = options.connectors.removeMcpServer(parsed.data.connectionId);
    if (!removed) return reject(res, 404, "connection_not_found");
    return send(res, 200, removed);
  }),

  [CONNECTOR_API_PATHS.execute]: connectorRoute(async (_req, res, options, body) => {
    const parsed = executeConnectorToolRequestSchema.safeParse(body);
    if (!parsed.success) return reject(res, 400, "invalid_request");
    try {
      return send(res, 200, await options.connectors.executeTool(parsed.data));
    } catch (error) {
      return handleConnectorError(res, error);
    }
  }),
};

/**
 * Open the first-run onboarding `Connect services` SettingsCard after Bot creation (Decision 0052).
 * Keeps the newly created Bot marked read so onboarding cards never show as urgent unread badges.
 */
export function maybeOpenOnboardingConnectorsCard(bots: BotService, bot: BotSummary): void {
  if (bot.preset === "blank") return;
  const payload = buildConnectServicesSettingPayload({
    preset: bot.preset,
    requestedBy: "onboarding",
  });
  bots.openDecisionCard({
    botId: bot.id,
    kind: "setting",
    intentKey: `onboarding:connect:${bot.id}`,
    payload,
  });
  const latest = bots.getBot(bot.id);
  if (latest) {
    bots.markRead(bot.id, latest.bot.lastMessageSeq);
  }
}

/**
 * Bridge between `@sigo/connectors` / `CapabilityGate` `park_for_decision` outcomes and `@sigo/bots`
 * non-delegable `Guardrail` `DecisionCard`s + `BrainEnginePort.signal` wakeups (ADR-0031).
 */
export function createConnectorGuardrailBridge(options: {
  readonly getBots: () => BotService | undefined;
}): {
  readonly openGuardrailDecision: (
    input: OpenConnectorGuardrailInput,
  ) => { readonly cardId: string } | undefined;
  readonly wrapCapabilityGate: (base: CapabilityGate) => CapabilityGate;
  readonly attachBotEvents: (bots: BotService, engine: BrainEnginePort) => () => void;
} {
  const pendingSignals = new Map<string, { readonly botId: string; readonly signalKey: string }>();

  function openGuardrailDecision(
    input: OpenConnectorGuardrailInput,
  ): { readonly cardId: string } | undefined {
    const bots = options.getBots();
    if (!bots) return undefined;
    const opened = bots.openDecisionCard({
      botId: input.botId,
      kind: "guardrail",
      intentKey: input.intentHash,
      payload: {
        title: `Approve ${input.toolName}`,
        ruleId: input.ruleId,
        ruleLabel: input.ruleLabel,
        actionCommand: input.actionCommand,
        detail: input.detail,
      },
    });
    pendingSignals.set(opened.card.id, {
      botId: input.botId,
      signalKey: `gate:${input.intentHash}`,
    });
    return { cardId: opened.card.id };
  }

  function wrapCapabilityGate(base: CapabilityGate): CapabilityGate {
    return {
      evaluate(request) {
        const decision = base.evaluate(request);
        if (decision.decision === "park_for_decision" && decision.kind === "guardrail") {
          const bots = options.getBots();
          if (bots) {
            const payload = decision.payload;
            const ruleId =
              typeof payload["ruleId"] === "string"
                ? payload["ruleId"]
                : typeof payload["reason"] === "string"
                  ? payload["reason"]
                  : request.tool.effect === "external_send"
                    ? "external_send"
                    : "tainted_write";
            const ruleLabel =
              typeof payload["ruleLabel"] === "string"
                ? payload["ruleLabel"]
                : request.tool.effect === "external_send"
                  ? "External send requires human approval"
                  : "Tainted turn write requires approval";
            const actionCommand =
              typeof payload["actionCommand"] === "string"
                ? payload["actionCommand"]
                : `${request.tool.name} ${JSON.stringify(request.args ?? {})}`.slice(0, 400);
            const detail =
              typeof payload["detail"] === "string"
                ? payload["detail"]
                : request.tainted
                  ? "Blocked from unapproved execution during a tainted turn; review before approving."
                  : "External actions always require explicit human approval.";
            const opened = bots.openDecisionCard({
              botId: request.botId,
              kind: "guardrail",
              intentKey: decision.intentHash,
              payload: {
                title: `Approve ${request.tool.name}`,
                ruleId,
                ruleLabel,
                actionCommand,
                detail,
              },
            });
            pendingSignals.set(opened.card.id, {
              botId: request.botId,
              signalKey: `gate:${decision.intentHash}`,
            });
          }
        }
        return decision;
      },
    };
  }

  function attachBotEvents(bots: BotService, engine: BrainEnginePort): () => void {
    return bots.subscribe((event) => {
      if (event.kind !== "decision_card_updated") return;
      const card = event.card;
      if (card.kind !== "guardrail" || card.status === "pending") return;
      const pending = pendingSignals.get(card.id);
      if (!pending) return;
      pendingSignals.delete(card.id);

      const signalPayload: Record<string, unknown> =
        card.status === "answered" && card.answer?.decision === "approve"
          ? { decision: "approve" }
          : {
              decision: "reject",
              ...(card.status === "answered" &&
              card.answer?.decision === "reject" &&
              card.answer.note
                ? { note: card.answer.note }
                : card.staleReason
                  ? { note: card.staleReason }
                  : {}),
            };

      void (async () => {
        const inspected = await engine.inspectBot(pending.botId);
        const parked = inspected.parkedTools.find((tool) => tool.signalKey === pending.signalKey);
        if (!parked) return;
        await engine.deliverSignal({
          taskId: parked.taskId,
          signalKey: parked.signalKey,
          payload: signalPayload,
        });
      })().catch(() => {
        // Parked tool may have already timed out or been cancelled.
      });
    });
  }

  return {
    openGuardrailDecision,
    wrapCapabilityGate,
    attachBotEvents,
  };
}

/**
 * Wrap the default Bot responder so conversational prompts like `"connect github"` or
 * `"connect services"` invoke `connectors_open_settings_card` inline in the Bot conversation.
 */
export function createConnectorAwareBotResponder(
  baseResponder: (request: DefaultBotResponderRequest) => DefaultBotResponderStep,
): (request: DefaultBotResponderRequest) => DefaultBotResponderStep {
  return (request) => {
    const lastMsg = request.messages[request.messages.length - 1];
    if (lastMsg?.role === "toolResult" && lastMsg.toolName === "connectors_open_settings_card") {
      return {
        kind: "text",
        text: "I added a Connect services card above — authorize what you need and click Done when ready.",
      };
    }

    if (lastMsg?.role === "user" && request.toolNames.includes("connectors_open_settings_card")) {
      const text = lastMsg.text.trim();
      if (
        /\bconnect\b.*\b(github|linear|sentry|slack|service|services|connector|connectors)\b/i.test(
          text,
        )
      ) {
        const mentioned: FirstPartyConnectorId[] = [];
        if (/\bgithub\b/i.test(text)) mentioned.push("github");
        if (/\blinear\b/i.test(text)) mentioned.push("linear");
        if (/\bsentry\b/i.test(text)) mentioned.push("sentry");
        if (/\bslack\b/i.test(text)) mentioned.push("slack");
        return {
          kind: "tool_call",
          id: `conn_card_${randomBytes(4).toString("hex")}`,
          name: "connectors_open_settings_card",
          args: mentioned.length > 0 ? { connectorIds: mentioned } : {},
        };
      }
    }

    return baseResponder(request);
  };
}
