import { join } from "node:path";

import type { BotService } from "@sigo/bots/server";
import type { createBotStore } from "@sigo/bots/server";
import { cliKindForBrainAdapter, subscriptionKeyForCli } from "@sigo/model-access/contract";
import type { ModelAccessService } from "@sigo/model-access/server";
import {
  createBrainProviderRegistry,
  createNodeCliSubprocessPort,
  createPiBrainAdapter,
  DEFAULT_CLI_TURN_DEADLINES,
  superviseCliTurns,
  type PiBrainAdapterOptions,
} from "@sigo/pi-brain-adapter";

import type { createBotTurnLog } from "./bot-turn-log.ts";
import type { HostDaemonOptions } from "./daemon.ts";
import { loginShellCodingPlanLaunch } from "./host-login-shell.ts";
import { findBotsUsingSubscription, resolveBotBrainModelRef } from "./model-access-runtime.ts";
import type { createSkillsBotBridge } from "./skills-api.ts";

export interface BotBrainEngineOptions {
  readonly stateDirectory: string;
  readonly options: HostDaemonOptions;
  readonly modelAccess: ModelAccessService;
  readonly providerRegistry: ReturnType<typeof createBrainProviderRegistry>;
  readonly botToolPacks: NonNullable<PiBrainAdapterOptions["toolPacks"]>;
  readonly capabilityGate: NonNullable<PiBrainAdapterOptions["capabilityGate"]>;
  readonly botStore: ReturnType<typeof createBotStore>;
  readonly botTurnLog: ReturnType<typeof createBotTurnLog>;
  readonly botTurnDeadlines: typeof DEFAULT_CLI_TURN_DEADLINES | undefined;
  readonly getBots: () => BotService | undefined;
  readonly skillsBridge: ReturnType<typeof createSkillsBotBridge>;
}

/**
 * Coding-plan CLI providers and the Pi engine: CLI turn deadlines, quota attribution, guardrail
 * DecisionCard routing, and turn taint propagation.
 */
export async function createBotBrainEngine(
  input: BotBrainEngineOptions,
): Promise<Awaited<ReturnType<typeof createPiBrainAdapter>>> {
  const { modelAccess, options, providerRegistry, botTurnLog, botTurnDeadlines } = input;
  providerRegistry.registerCliSubscriptionProviders({
    // Every coding plan turn ends: deadlines stop a silent agent, and each turn reports for the turn log.
    subprocess: superviseCliTurns(
      options.modelAccess?.cliSubprocess ??
        createNodeCliSubprocessPort({
          launch: loginShellCodingPlanLaunch(() => modelAccess.listCliDetections()),
        }),
      {
        ...(botTurnDeadlines !== undefined && { deadlines: botTurnDeadlines }),
        onTurnReport: (report) => botTurnLog.recordCliReport(report),
      },
    ),
    onQuotaExhausted: (evt) => {
      const botsService = input.getBots();
      if (
        evt.provider === "claude-agent-sdk" ||
        evt.provider === "codex-app-server" ||
        evt.provider === "antigravity-acp"
      ) {
        const cliKind = cliKindForBrainAdapter(evt.provider);
        const subscriptionKey = subscriptionKeyForCli(cliKind);
        const affectedBotIds = botsService
          ? findBotsUsingSubscription(
              botsService,
              modelAccess,
              subscriptionKey,
              evt.botId ? [evt.botId] : [],
            )
          : evt.botId
            ? [evt.botId]
            : [];
        modelAccess.reportQuotaExhausted({
          subscriptionKey,
          ...(evt.resetsAt !== undefined && { resetsAt: evt.resetsAt }),
          reason: evt.message,
          affectedBotIds,
        });
      }
    },
  });
  return createPiBrainAdapter({
    engineDbPath: join(input.stateDirectory, "pi-engine.sqlite"),
    providerRegistry,
    resolveBotModel: (botId, _configuredModel, slot) =>
      resolveBotBrainModelRef({
        botId,
        ...(slot !== undefined && { slot }),
        modelAccess,
        registry: providerRegistry,
      }),
    toolPacks: input.botToolPacks,
    capabilityGate: input.capabilityGate,
    toolIdempotency: input.botStore.toolIdempotency,
    compactionMirror: input.botStore.compactionMirror,
    recoverySeed: input.botStore.recoverySeed,
    onGateDecisionParked: async (info) => {
      if (
        info.kind === "guardrail" &&
        typeof info.payload["ruleId"] === "string" &&
        typeof info.payload["ruleLabel"] === "string" &&
        typeof info.payload["actionCommand"] === "string" &&
        typeof info.payload["detail"] === "string"
      ) {
        input.getBots()?.openDecisionCard({
          botId: info.botId,
          kind: "guardrail",
          intentKey: info.signalKey,
          payload: {
            title: `Approve ${info.toolName}`,
            ruleId: info.payload["ruleId"],
            ruleLabel: info.payload["ruleLabel"],
            actionCommand: info.payload["actionCommand"],
            detail: info.payload["detail"],
            signalKey: info.signalKey,
            toolName: info.toolName,
          },
          ...(info.expiresAt !== undefined && { expiresAt: info.expiresAt }),
        });
        return;
      }
      if (info.kind === "guardrail" && info.payload["effect"] === "external_send") {
        input.getBots()?.openDecisionCard({
          botId: info.botId,
          kind: "guardrail",
          intentKey: info.signalKey,
          payload: {
            title: `Approve ${info.toolName}`,
            ruleId: "external_send",
            ruleLabel: "External send requires human approval",
            actionCommand: `${info.toolName} ${JSON.stringify(info.payload["args"] ?? {})}`.slice(
              0,
              400,
            ),
            detail: "External actions always require explicit human approval.",
            signalKey: info.signalKey,
            toolName: info.toolName,
          },
          ...(info.expiresAt !== undefined && { expiresAt: info.expiresAt }),
        });
        return;
      }
      await input.skillsBridge.onGateDecisionParked(info);
    },
    onTurnTainted: (botId) => input.getBots()?.markTurnTainted(botId),
  });
}
