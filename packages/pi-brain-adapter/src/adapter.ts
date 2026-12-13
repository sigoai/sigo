import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Models } from "@earendil-works/pi-ai";
import {
  CompactionTask,
  type Conversation,
  type ConversationId,
  ProviderDoc,
  type Wake,
  createRegistry,
  defineExtension,
  type Extension,
  Harness,
  hook,
  section,
} from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { createToolSearchExtension } from "@earendil-works/pi-durable/tool-search";
import {
  type BotRecoverySeedPort,
  type BotToolPackRegistry,
  type BrainBotConfig,
  type BrainEnginePort,
  type BrainModelRef,
  type BrainPromptSection,
  type BrainWakeState,
  type CapabilityGate,
  type CompactionMirrorPort,
  type CompactionMirrorRecord,
  type ToolIdempotencyPort,
} from "@sigo/bot-tooling";

import type { AdapterCore } from "./adapter-core.ts";
import { SigoBotMetaDoc, SigoBotRegistryDoc, SigoParkedToolsDoc } from "./adapter-docs.ts";
import { createInspectApi } from "./adapter-inspect.ts";
import { createSessionApi } from "./adapter-session.ts";
import { createStreamApi } from "./adapter-stream.ts";
import { createTurnApi } from "./adapter-turns.ts";
import { serializeCompactionMessages, toBrainWakeState } from "./adapter-utils.ts";
import {
  type BrainProviderRegistryHandle,
  resolveProviderRegistryBinding,
} from "./brain-provider-registry.ts";
import {
  type ConstraintCandidateExtractor,
  defaultExtractConstraintCandidates,
  formatCompactionSummary,
  verifyConstraintCandidates,
} from "./compaction.ts";
import { buildToolPackExtensions, type GateDecisionParkedInfo } from "./tool-bridge.ts";

/** Configuration options for creating a Pi-backed `BrainEnginePort`. */
export interface PiBrainAdapterOptions {
  /** Absolute path to the isolated disposable `pi-engine.sqlite` file. */
  readonly engineDbPath: string;
  /**
   * Multi-provider registry supporting BYOK, custom HTTPS, and personal subscription CLI adapters.
   * Tests register a scripted provider through `@sigo/pi-brain-adapter/testing`.
   */
  readonly providerRegistry: BrainProviderRegistryHandle;
  /** Optional dynamic model resolver overriding per-Bot model selection from `@sigo/model-access` slots. */
  readonly resolveBotModel?: (
    botId: string,
    defaultModel: BrainModelRef,
    slot?: "brain" | "routineCheap",
  ) => BrainModelRef;
  /** Optional BotToolPack registry whose tools are exposed to Bot brains. */
  readonly toolPacks?: BotToolPackRegistry;
  /** Optional CapabilityGate evaluated before executing tools. */
  readonly capabilityGate?: CapabilityGate;
  /** Port recording `(botId, piToolCallId)` receipts in `bots.sqlite`. */
  readonly toolIdempotency?: ToolIdempotencyPort;
  /** Port mirroring compaction summaries and verified `ConstraintLedger` into `bots.sqlite`. */
  readonly compactionMirror?: CompactionMirrorPort;
  /** Port supplying `SOUL.md`, `MEMORY.md`, compaction mirror, and recent messages on rebuild. */
  readonly recoverySeed?: BotRecoverySeedPort;
  /** Optional custom constraint extractor run inside `CompactionHooks.beforeCompact`. */
  readonly extractConstraintCandidates?: ConstraintCandidateExtractor;
  /** Override Pi's `compaction.keepRecentTokens` (useful for deterministic compaction tests). */
  readonly compactionKeepRecentTokens?: number;
  /** Optional wake callback notified whenever `getWakeState()` changes (for DO alarms / schedulers). */
  readonly onWakeChange?: (wake: BrainWakeState) => void;
  /** Optional callback invoked whenever a `CapabilityGate` parks a tool call for DecisionCard approval. */
  readonly onGateDecisionParked?: (info: GateDecisionParkedInfo) => Promise<void> | void;
  /** Optional callback invoked whenever a Bot turn becomes tainted by untrusted content. */
  readonly onTurnTainted?: (botId: string) => Promise<void> | void;
  /** Optional clock override (defaults to `Date.now`). */
  readonly now?: () => number;
}

/**
 * Create a `BrainEnginePort` implementation backed by `@earendil-works/pi-durable` and an isolated
 * `pi-engine.sqlite` database. Keeps all Pi types and execution caches strictly quarantined.
 */
export async function createPiBrainAdapter(
  options: PiBrainAdapterOptions,
): Promise<BrainEnginePort> {
  mkdirSync(dirname(options.engineDbPath), { recursive: true });

  const clock = options.now ?? (() => Date.now());
  const registryBinding = resolveProviderRegistryBinding(options.providerRegistry);
  const models: Models = registryBinding.models;
  const registry = createRegistry();

  // In-memory lookup maps hydrated on open and kept in sync with `SigoBotRegistryDoc` / `SigoBotMetaDoc`.
  const botToConversationId = new Map<string, ConversationId>();
  const conversationToBotId = new Map<number, string>();
  const providerSessionToBotId = new Map<string, string>();
  const botCompactionEpochs = new Map<string, number>();
  const taintedConversations = new Set<number>();
  const lastMirrorByBot = new Map<string, CompactionMirrorRecord>();
  let harnessRef: Harness | undefined;

  registryBinding.setSessionScopeResolver((sessionId) => {
    const botId =
      (sessionId ? providerSessionToBotId.get(sessionId) : undefined) ?? sessionId ?? "default";
    const compactionEpoch = botCompactionEpochs.get(botId) ?? 0;
    return { botId, compactionEpoch };
  });

  if (options.toolPacks) {
    const toolPacks = options.toolPacks;
    registryBinding.setBridgeToolExecutor(async ({ botId, callId, name, arguments: args }) => {
      const tool = toolPacks
        .listPacks()
        .flatMap((pack) => pack.tools)
        .find((candidate) => candidate.name === name);
      if (!tool) {
        return {
          text: `Disallowed or unknown tool "${name}" is not in Sigo's BotToolPack.`,
          isError: true,
        };
      }
      const convId = botToConversationId.get(botId);
      const tainted = convId !== undefined && taintedConversations.has(Number(convId));
      if (options.capabilityGate) {
        const decision = options.capabilityGate.evaluate({
          botId,
          callId,
          tool,
          args,
          tainted,
        });
        if (decision.decision === "deny") {
          return {
            text: `Blocked by policy (${decision.code}): ${decision.reason}`,
            isError: true,
          };
        }
        if (decision.decision === "park_for_decision") {
          const signalKey = `gate:${decision.intentHash}`;
          await options.onGateDecisionParked?.({
            botId,
            taskId: callId,
            callId,
            toolName: tool.name,
            signalKey,
            kind: decision.kind,
            intentHash: decision.intentHash,
            payload: decision.payload,
            ...(decision.expiresAt !== undefined && { expiresAt: decision.expiresAt }),
          });
          return {
            text: `Action paused pending human approval on DecisionCard (${decision.kind}).`,
            isError: false,
          };
        }
      }
      const outcome = await tool.execute(args, {
        botId,
        callId,
        taskId: callId,
        tainted,
        now: clock,
      });
      if (outcome.kind === "park") {
        return {
          text: `Action parked awaiting signal (${outcome.signalKey}).`,
          isError: false,
        };
      }
      if (outcome.tainted && convId !== undefined) {
        taintedConversations.add(Number(convId));
        if (harnessRef) {
          await harnessRef.commit(async (tx) => {
            const meta = await tx.doc(SigoBotMetaDoc, convId);
            meta.tainted = true;
          }, BACKGROUND_CONTEXT);
        }
        await options.onTurnTainted?.(botId);
      }
      return { text: outcome.text, isError: outcome.isError };
    });
  }

  const coreExtension = defineExtension({
    name: "sigo.core",
    sections: [
      section(
        "sigo_bot_context",
        async (input, context) => {
          const meta = await input.read.snapshot(SigoBotMetaDoc, input.conversationId, context);
          if (!meta || meta.sections.length === 0) return undefined;
          return meta.sections
            .map((entry) => `<${entry.key}>\n${entry.content}\n</${entry.key}>`)
            .join("\n\n");
        },
        { tag: false },
      ),
    ],
    hooks: [
      hook(CompactionTask, {
        beforeCompact: async (compaction, api, _context) => {
          const botId = conversationToBotId.get(Number(api.conversationId)) ?? "";
          if (!botId) return undefined;

          const transcriptText = serializeCompactionMessages(compaction.messages);
          const previous = options.compactionMirror?.getLatest(botId) ?? lastMirrorByBot.get(botId);
          const candidates = options.extractConstraintCandidates
            ? await options.extractConstraintCandidates({
                botId,
                transcriptText,
                ...(compaction.instructions !== undefined && {
                  instructions: compaction.instructions,
                }),
              })
            : defaultExtractConstraintCandidates(transcriptText);

          const now = api.now();
          const verifiedConstraints = verifyConstraintCandidates(
            candidates,
            transcriptText,
            now,
            previous?.constraints ?? [],
          );

          const summary = formatCompactionSummary({
            ...(previous !== undefined && { previousSummary: previous.summary }),
            transcriptText,
            constraints: verifiedConstraints,
            ...(compaction.instructions !== undefined && { instructions: compaction.instructions }),
          });

          const nextEpoch = (previous?.compactionEpoch ?? 0) + 1;
          const mirror: CompactionMirrorRecord = {
            botId,
            compactionEpoch: nextEpoch,
            summary,
            constraints: verifiedConstraints,
            updatedAt: now,
          };

          lastMirrorByBot.set(botId, mirror);
          botCompactionEpochs.set(botId, nextEpoch);
          options.compactionMirror?.save(mirror);
          await registryBinding.invalidateBotCliSessions(botId, nextEpoch);

          return { kind: "summary", summary };
        },
      }),
    ],
  });

  const toolSearchExtension = createToolSearchExtension();
  registry.install(coreExtension);
  registry.install(toolSearchExtension);

  const packExtensionsByName = new Map<string, Extension>();
  if (options.toolPacks) {
    const builtExtensions = buildToolPackExtensions(options.toolPacks.listPacks(), {
      ...(options.capabilityGate !== undefined && { capabilityGate: options.capabilityGate }),
      ...(options.toolIdempotency !== undefined && { toolIdempotency: options.toolIdempotency }),
      callbacks: {
        resolveBotId(conversationId: number): string {
          return conversationToBotId.get(conversationId) ?? "";
        },
        isTainted(conversationId: number): boolean {
          return taintedConversations.has(conversationId);
        },
        async markTainted(conversationId: number): Promise<void> {
          taintedConversations.add(conversationId);
          const botId = conversationToBotId.get(conversationId);
          const typedConvId = botId ? botToConversationId.get(botId) : undefined;
          if (harnessRef && typedConvId !== undefined) {
            await harnessRef.commit(async (tx) => {
              const meta = await tx.doc(SigoBotMetaDoc, typedConvId);
              meta.tainted = true;
            }, BACKGROUND_CONTEXT);
          }
          if (botId) {
            await options.onTurnTainted?.(botId);
          }
        },
        ...(options.onGateDecisionParked !== undefined && {
          onGateDecisionParked: options.onGateDecisionParked,
        }),
        async recordParked(info): Promise<void> {
          if (!harnessRef) return;
          await harnessRef.commit(async (tx) => {
            const doc = await tx.doc(SigoParkedToolsDoc);
            doc.parked[info.taskId] = {
              botId: info.botId,
              taskId: info.taskId,
              callId: info.callId,
              toolName: info.toolName,
              signalKey: info.signalKey,
              ...(info.until !== undefined && { until: info.until }),
            };
          }, BACKGROUND_CONTEXT);
        },
        async clearParked(taskId: string): Promise<void> {
          if (!harnessRef) return;
          await harnessRef.commit(async (tx) => {
            const doc = await tx.doc(SigoParkedToolsDoc);
            delete doc.parked[taskId];
          }, BACKGROUND_CONTEXT);
        },
      },
    });
    for (const ext of builtExtensions) {
      registry.install(ext);
      const packName = ext.name.replace(/^sigo\.pack\./, "");
      packExtensionsByName.set(packName, ext);
    }
  }

  const storage = await openNodeSqliteStorage(options.engineDbPath);
  const harness = await Harness.open(
    storage,
    {
      models,
      registry,
      now: clock,
      settings: {
        compaction: {
          enabled: true,
          ...(options.compactionKeepRecentTokens !== undefined && {
            keepRecentTokens: options.compactionKeepRecentTokens,
          }),
        },
      },
      ...(options.onWakeChange !== undefined && {
        onWake: (wake: Wake) => options.onWakeChange?.(toBrainWakeState(wake)),
      }),
    },
    BACKGROUND_CONTEXT,
  );
  harnessRef = harness;

  // Hydrate existing botId <-> ConversationId mappings on reopen from pi-engine.sqlite.
  await harness.commit(async (tx) => {
    const botRegistry = await tx.doc(SigoBotRegistryDoc);
    const page = await tx.scanConversations({}, 500);
    const convByNum = new Map<number, ConversationId>();
    for (const conv of page.items) {
      convByNum.set(Number(conv.id), conv.id);
    }
    for (const [botId, record] of Object.entries(botRegistry.bots)) {
      const typedId = convByNum.get(record.conversationId);
      if (typedId !== undefined) {
        botToConversationId.set(botId, typedId);
        conversationToBotId.set(Number(typedId), botId);
        botCompactionEpochs.set(botId, record.compactionEpoch);
        const providerDoc = await tx.doc(ProviderDoc, typedId);
        providerSessionToBotId.set(providerDoc.sessionId, botId);
        const meta = await tx.doc(SigoBotMetaDoc, typedId);
        if (meta.tainted) taintedConversations.add(Number(typedId));
      }
    }
  }, BACKGROUND_CONTEXT);

  function resolveExtensions(config: BrainBotConfig): Extension[] {
    const selected: Extension[] = [coreExtension];
    if (config.enableToolSearch) {
      selected.push(toolSearchExtension);
    }
    const packNames = config.toolPackNames ?? Array.from(packExtensionsByName.keys());
    for (const name of packNames) {
      const ext = packExtensionsByName.get(name);
      if (ext) selected.push(ext);
    }
    return selected;
  }

  async function requireConversation(botId: string): Promise<Conversation> {
    const convId = botToConversationId.get(botId);
    if (convId === undefined) {
      throw new Error(
        `No brain session initialized for bot "${botId}". Call ensureBotSession first.`,
      );
    }
    const conversation = await harness.conversation(convId, BACKGROUND_CONTEXT);
    if (!conversation) {
      throw new Error(
        `Conversation ${String(convId)} missing from pi-engine.sqlite for bot "${botId}".`,
      );
    }
    return conversation;
  }

  async function applyBotConfig(
    conversation: Conversation,
    botId: string,
    config: BrainBotConfig,
    sectionsOverride?: readonly BrainPromptSection[],
  ): Promise<void> {
    const resolvedModel =
      options.resolveBotModel?.(botId, config.model, config.modelSlot) ?? config.model;
    await conversation.configure(
      {
        model: { provider: resolvedModel.provider, modelId: resolvedModel.modelId },
        extensions: resolveExtensions(config),
        ...(config.instructions !== undefined && { instructions: config.instructions }),
        ...(config.maxTurns !== undefined && { maxTurns: config.maxTurns }),
        ...(options.compactionKeepRecentTokens !== undefined && {
          compaction: { keepRecentTokens: options.compactionKeepRecentTokens },
        }),
      },
      BACKGROUND_CONTEXT,
    );

    const nextSections = sectionsOverride ?? config.sections;
    if (nextSections !== undefined) {
      await harness.commit(async (tx) => {
        const meta = await tx.doc(SigoBotMetaDoc, conversation.id);
        meta.botId = botId;
        meta.sections = nextSections.map((item) => ({ key: item.key, content: item.content }));
      }, BACKGROUND_CONTEXT);
    }
  }

  const core: AdapterCore = {
    options,
    registryBinding,
    models,
    harness,
    botToConversationId,
    conversationToBotId,
    providerSessionToBotId,
    botCompactionEpochs,
    taintedConversations,
    lastMirrorByBot,
    resolveExtensions,
    requireConversation,
    applyBotConfig,
    resolveModel: (botId, config) =>
      options.resolveBotModel?.(botId, config.model, config.modelSlot) ?? config.model,
  };

  return {
    ...createSessionApi(core),
    ...createStreamApi(core),
    ...createTurnApi(core),
    ...createInspectApi(core),
  };
}
