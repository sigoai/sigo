// Shared runtime state and helpers passed to the Pi brain adapter API modules.
import type { Models } from "@earendil-works/pi-ai";
import type { Conversation, ConversationId, Extension, Harness } from "@earendil-works/pi-durable";
import type {
  BrainBotConfig,
  BrainModelRef,
  BrainPromptSection,
  CompactionMirrorRecord,
} from "@sigo/bot-tooling";

import type { PiBrainAdapterOptions } from "./adapter.ts";
import type { resolveProviderRegistryBinding } from "./brain-provider-registry.ts";

export interface AdapterCore {
  readonly options: PiBrainAdapterOptions;
  readonly registryBinding: ReturnType<typeof resolveProviderRegistryBinding>;
  readonly models: Models;
  readonly harness: Harness;
  readonly botToConversationId: Map<string, ConversationId>;
  readonly conversationToBotId: Map<number, string>;
  readonly providerSessionToBotId: Map<string, string>;
  readonly botCompactionEpochs: Map<string, number>;
  readonly taintedConversations: Set<number>;
  readonly lastMirrorByBot: Map<string, CompactionMirrorRecord>;
  resolveExtensions(config: BrainBotConfig): Extension[];
  requireConversation(botId: string): Promise<Conversation>;
  applyBotConfig(
    conversation: Conversation,
    botId: string,
    config: BrainBotConfig,
    sectionsOverride?: readonly BrainPromptSection[],
  ): Promise<void>;
  resolveModel(botId: string, config: BrainBotConfig): BrainModelRef;
}
