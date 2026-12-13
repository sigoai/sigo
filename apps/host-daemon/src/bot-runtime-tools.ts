import {
  blockTaintedWritesRule,
  createBotToolPackRegistry,
  createCapabilityGate,
  requireGuardrailForExternalSendRule,
} from "@sigo/bot-tooling";
import {
  createBotCoreToolPack,
  type BotService,
  type createBotFileStore,
  type createBotStore,
} from "@sigo/bots/server";
import {
  createConnectorCapabilityGateRule,
  createConnectorToolPack,
  findFirstPartyConnectorTool,
  type createConnectorService,
  type createConnectorStore,
} from "@sigo/connectors/server";
import { createRoutinesToolPack, type createRoutineService } from "@sigo/routines/server";
import { createSkillsToolPack, type createSkillService } from "@sigo/skills/server";

import type { createSkillsBotBridge } from "./skills-api.ts";

export interface BotToolPacksOptions {
  readonly botStore: ReturnType<typeof createBotStore>;
  readonly botFiles: ReturnType<typeof createBotFileStore>;
  readonly skills: ReturnType<typeof createSkillService>;
  readonly connectors: ReturnType<typeof createConnectorService>;
  readonly connectorStore: ReturnType<typeof createConnectorStore>;
  readonly routines: ReturnType<typeof createRoutineService>;
  readonly getBots: () => BotService | undefined;
  readonly skillsBridge: ReturnType<typeof createSkillsBotBridge>;
}

/**
 * Bot tool packs (core, skills, connectors, routines) and the CapabilityGate that parks tainted
 * writes, external sends, and connector grants for human approval.
 */
export function createBotToolRuntime(input: BotToolPacksOptions): {
  toolPacks: ReturnType<typeof createBotToolPackRegistry>;
  capabilityGate: ReturnType<typeof createCapabilityGate>;
} {
  const toolPacks = createBotToolPackRegistry();
  toolPacks.register(
    createBotCoreToolPack({
      store: input.botStore,
      files: input.botFiles,
      onMemoryUpdated: (botId, receipt) => input.getBots()?.handleMemoryUpdated(botId, receipt),
      onCreateTask: async (task) => {
        const created = await input.getBots()?.createTask({
          botId: task.botId,
          title: task.title,
          ...(task.acceptanceCriteria && { acceptanceCriteria: task.acceptanceCriteria }),
          ...(task.command && { command: task.command }),
        });
        return created?.task;
      },
    }),
  );
  toolPacks.register(
    createSkillsToolPack({
      skills: input.skills,
      getActiveTurnId: (botId) => input.getBots()?.getActiveTurnId(botId),
      onSkillSaved: (receipt) => input.skillsBridge.onSkillSaved(receipt),
      onUntrustedSkillRead: (info) => input.skillsBridge.onUntrustedSkillRead(info),
      getTurnTaintLineage: (botId) => input.skillsBridge.getTurnTaintLineage(botId),
    }),
  );
  toolPacks.register(
    createConnectorToolPack({
      service: input.connectors,
      onOpenConnectServicesCard: ({ botId, payload }) => {
        const opened = input.getBots()?.openDecisionCard({
          botId,
          kind: "setting",
          payload,
        });
        return opened ? { cardId: opened.card.id } : undefined;
      },
    }),
  );
  toolPacks.register(createRoutinesToolPack(input.routines));
  // CapabilityGate parks are routed once through `onGateDecisionParked` so connector and skill guardrails never open duplicate DecisionCards.
  const capabilityGate = createCapabilityGate([
    createConnectorCapabilityGateRule({
      resolveConnection(botId, toolName, args) {
        const explicitConnId =
          args !== null &&
          typeof args === "object" &&
          "connectionId" in args &&
          typeof args.connectionId === "string"
            ? args.connectionId
            : undefined;
        if (toolName === "mcp_call_tool") {
          if (!explicitConnId) return undefined;
          const connection = input.connectors.getConnection(explicitConnId);
          if (!connection) return undefined;
          return { connection, grant: input.connectorStore.getGrant(botId, connection.id) };
        }
        const found = findFirstPartyConnectorTool(toolName);
        if (!found) return undefined;
        if (explicitConnId) {
          const connection = input.connectors.getConnection(explicitConnId);
          if (!connection) return undefined;
          return { connection, grant: input.connectorStore.getGrant(botId, connection.id) };
        }
        return input.connectors.findBotConnectionForConnector(botId, found.manifest.id);
      },
    }),
    blockTaintedWritesRule(),
    requireGuardrailForExternalSendRule(),
  ]);
  return { toolPacks, capabilityGate };
}
