// Inspection and lifecycle methods for the Pi brain adapter.
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { BrainBotInspection, BrainParkedToolInfo, BrainWakeState } from "@sigo/bot-tooling";

import type { AdapterCore } from "./adapter-core.ts";
import { SigoBotRegistryDoc, SigoParkedToolsDoc } from "./adapter-docs.ts";
import { toBrainWakeState } from "./adapter-utils.ts";

export interface InspectApi {
  getWakeState(): BrainWakeState;
  inspectBot(botId: string): Promise<BrainBotInspection>;
  resume(): void;
  waitForIdle(botId?: string): Promise<void>;
  close(): Promise<void>;
}

export function createInspectApi(core: AdapterCore): InspectApi {
  return {
    getWakeState() {
      return toBrainWakeState(core.harness.wake());
    },

    async inspectBot(botId) {
      const convId = core.botToConversationId.get(botId);
      const inspection = await core.harness.inspect(BACKGROUND_CONTEXT);
      const parkedDoc = await core.harness.snapshot(SigoParkedToolsDoc, BACKGROUND_CONTEXT);
      const botRegistry = await core.harness.snapshot(SigoBotRegistryDoc, BACKGROUND_CONTEXT);

      const botTasks =
        convId === undefined
          ? []
          : inspection.tasks.filter((task) => task.record.conversationId === convId);

      const liveSleepingIds = new Set(
        botTasks
          .filter((task) => task.state.kind === "sleeping")
          .map((task) => String(task.record.id)),
      );

      const parkedTools: BrainParkedToolInfo[] = [];
      if (parkedDoc) {
        for (const info of Object.values(parkedDoc.parked)) {
          if (info.botId !== botId) continue;
          if (!liveSleepingIds.has(info.taskId)) continue;
          parkedTools.push({
            botId: info.botId,
            taskId: info.taskId,
            callId: info.callId,
            toolName: info.toolName,
            signalKey: info.signalKey,
            ...(info.until !== undefined && { until: info.until }),
          });
        }
      }

      return {
        botId,
        activeTasks: botTasks.length,
        parkedTools,
        compactionEpoch: botRegistry?.bots[botId]?.compactionEpoch ?? 0,
      };
    },

    resume() {
      core.harness.resume();
    },

    async waitForIdle(botId) {
      if (botId !== undefined) {
        if (!core.botToConversationId.has(botId)) return;
        const conversation = await core.requireConversation(botId);
        await conversation.waitForIdle(BACKGROUND_CONTEXT);
        return;
      }
      await core.harness.waitForIdle(BACKGROUND_CONTEXT);
    },

    async close() {
      await core.harness.close(BACKGROUND_CONTEXT);
    },
  };
}
