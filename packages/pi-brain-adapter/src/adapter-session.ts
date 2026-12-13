// Bot session lifecycle methods for the Pi brain adapter.
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Message } from "@earendil-works/pi-ai";
import { type Conversation, ProviderDoc, type Wake } from "@earendil-works/pi-durable";
import type { BrainBotConfig, BrainPromptSection } from "@sigo/bot-tooling";

import type { AdapterCore } from "./adapter-core.ts";
import { SigoBotMetaDoc, SigoBotRegistryDoc, SigoParkedToolsDoc } from "./adapter-docs.ts";
import { ZERO_USAGE, mergePromptSections } from "./adapter-utils.ts";
import { renderCompactionMirrorSection } from "./compaction.ts";

export interface SessionApi {
  ensureBotSession(
    botId: string,
    config: BrainBotConfig,
  ): Promise<{ readonly rebuiltFromSeed: boolean }>;
  configureBotSession(botId: string, config: BrainBotConfig): Promise<void>;
  deleteBotSession(botId: string): Promise<void>;
}

export function createSessionApi(core: AdapterCore): SessionApi {
  return {
    async ensureBotSession(botId, config) {
      const existingId = core.botToConversationId.get(botId);
      if (existingId !== undefined) {
        const existing = await core.harness.conversation(existingId, BACKGROUND_CONTEXT);
        if (existing) {
          await core.applyBotConfig(existing, botId, config);
          return { rebuiltFromSeed: false };
        }
      }

      const seed = core.options.recoverySeed?.loadSeed(botId);
      const rebuiltFromSeed = seed !== undefined;

      const seedSections: BrainPromptSection[] = [];
      if (seed?.soul) seedSections.push({ key: "soul", content: seed.soul });
      if (seed?.memory) seedSections.push({ key: "memory", content: seed.memory });
      if (seed?.compactionMirror) {
        seedSections.push({
          key: "compaction_mirror",
          content: renderCompactionMirrorSection(seed.compactionMirror),
        });
        core.lastMirrorByBot.set(botId, seed.compactionMirror);
      }
      const mergedSections = mergePromptSections(seedSections, config.sections ?? []);

      const resolvedModel = core.resolveModel(botId, config);
      let createdProviderSessionId: string | undefined;
      const initialEpoch = seed?.compactionMirror?.compactionEpoch ?? 0;

      const conversation = await core.harness.createConversation(
        {
          ownership: { kind: "ownerless" },
          agent: {
            model: { provider: resolvedModel.provider, modelId: resolvedModel.modelId },
            extensions: core.resolveExtensions(config),
            ...(config.instructions !== undefined && { instructions: config.instructions }),
            ...(config.maxTurns !== undefined && { maxTurns: config.maxTurns }),
            ...(core.options.compactionKeepRecentTokens !== undefined && {
              compaction: { keepRecentTokens: core.options.compactionKeepRecentTokens },
            }),
          },
          init: async (tx, conversationId) => {
            const botRegistry = await tx.doc(SigoBotRegistryDoc);
            botRegistry.bots[botId] = {
              conversationId: Number(conversationId),
              compactionEpoch: initialEpoch,
            };
            const providerDoc = await tx.doc(ProviderDoc, conversationId);
            createdProviderSessionId = providerDoc.sessionId;
            const meta = await tx.doc(SigoBotMetaDoc, conversationId);
            meta.botId = botId;
            meta.sections = mergedSections.map((item) => ({
              key: item.key,
              content: item.content,
            }));
            meta.tainted = false;
          },
        },
        BACKGROUND_CONTEXT,
      );

      core.botToConversationId.set(botId, conversation.id);
      core.conversationToBotId.set(Number(conversation.id), botId);
      core.botCompactionEpochs.set(botId, initialEpoch);
      if (createdProviderSessionId) {
        core.providerSessionToBotId.set(createdProviderSessionId, botId);
      }

      // Replay post-compaction normalized messages into the rebuilt Pi conversation as context entries.
      if (seed && seed.recentMessages.length > 0) {
        for (const msg of seed.recentMessages) {
          const modelMessage: Message =
            msg.role === "user"
              ? { role: "user", content: msg.text, timestamp: msg.createdAt }
              : {
                  role: "assistant",
                  content: [{ type: "text", text: msg.text }],
                  api: "sigo-seed",
                  provider: config.model.provider,
                  model: config.model.modelId,
                  usage: ZERO_USAGE,
                  stopReason: "stop",
                  timestamp: msg.createdAt,
                };
          const writeSubmission = await conversation.submit(
            {
              type: "write",
              requestId: `seed:${botId}:${msg.seq}`,
              entry: {
                kind: "sigo.seed-message",
                data: { seq: msg.seq, role: msg.role },
                model: [modelMessage],
              },
            },
            BACKGROUND_CONTEXT,
          );
          await writeSubmission.wait(BACKGROUND_CONTEXT);
        }
      }

      return { rebuiltFromSeed };
    },

    async configureBotSession(botId, config) {
      const conversation = await core.requireConversation(botId);
      await core.applyBotConfig(conversation, botId, config);
    },

    async deleteBotSession(botId) {
      const existingId = core.botToConversationId.get(botId);
      if (existingId !== undefined) {
        const conversation = await core.harness.conversation(existingId, BACKGROUND_CONTEXT);
        if (conversation) {
          await conversation.abort(BACKGROUND_CONTEXT, { background: true });
        }
        core.botToConversationId.delete(botId);
        core.conversationToBotId.delete(Number(existingId));
        core.taintedConversations.delete(Number(existingId));
      }
      core.lastMirrorByBot.delete(botId);
      core.botCompactionEpochs.delete(botId);
      for (const [sessionId, ownerBotId] of core.providerSessionToBotId.entries()) {
        if (ownerBotId === botId) core.providerSessionToBotId.delete(sessionId);
      }
      await core.registryBinding.invalidateBotCliSessions(botId);
      await core.harness.commit(async (tx) => {
        const botRegistry = await tx.doc(SigoBotRegistryDoc);
        delete botRegistry.bots[botId];
        if (existingId !== undefined) {
          const meta = await tx.doc(SigoBotMetaDoc, existingId);
          meta.botId = "";
          meta.sections = [];
          meta.tainted = false;
        }
        const parkedDoc = await tx.doc(SigoParkedToolsDoc);
        for (const [taskId, info] of Object.entries(parkedDoc.parked)) {
          if (info.botId === botId) {
            delete parkedDoc.parked[taskId];
          }
        }
      }, BACKGROUND_CONTEXT);
    },
  };
}

export type { Conversation, Wake };
