import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import type { Message, Models } from "@earendil-works/pi-ai";
import { contentText } from "@earendil-works/pi-ai/utils/text";
import {
  AssistantEntry,
  CompactionTask,
  type Conversation,
  type ConversationId,
  createRegistry,
  defineDoc,
  defineExtension,
  type EntryId,
  type Extension,
  Harness,
  hook,
  type JsonObject,
  LiveDoc,
  type TaskId,
  ProviderDoc,
  section,
  type Wake,
} from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { createToolSearchExtension } from "@earendil-works/pi-durable/tool-search";
import {
  hasUntrustedContentWrapper,
  type BotRecoverySeedPort,
  type BotToolPackRegistry,
  type BrainBotConfig,
  type BrainBotInspection,
  type BrainEnginePort,
  type BrainModelRef,
  type BrainParkedToolInfo,
  type BrainPromptSection,
  type BrainSignalRequest,
  type BrainSignalResult,
  type BrainStreamEvent,
  type BrainSubmissionHandle,
  type BrainSubmissionOutcome,
  type BrainSubmissionRequest,
  type BrainWakeState,
  type CapabilityGate,
  type CompactionMirrorPort,
  type CompactionMirrorRecord,
  type ToolIdempotencyPort,
} from "@sigo/bot-tooling";

import {
  type BrainProviderRegistryHandle,
  resolveProviderRegistryBinding,
} from "./brain-provider-registry.ts";
import {
  type ConstraintCandidateExtractor,
  defaultExtractConstraintCandidates,
  formatCompactionSummary,
  renderCompactionMirrorSection,
  verifyConstraintCandidates,
} from "./compaction.ts";
import {
  buildToolPackExtensions,
  SigoToolWakeSignal,
  type GateDecisionParkedInfo,
} from "./tool-bridge.ts";

/** Session-scoped document tracking `botId -> conversationId` and compaction epochs in `pi-engine.sqlite`. */
const SigoBotRegistryDoc = defineDoc<{
  bots: Record<string, { conversationId: number; compactionEpoch: number }>;
}>({
  kind: "sigo.bot-registry",
  version: 1,
  scope: "session",
  initial: () => ({ bots: {} }),
  checkpointWhen: () => true,
});

/** Conversation-scoped document holding rendered prompt sections and taint flag in `pi-engine.sqlite`. */
const SigoBotMetaDoc = defineDoc<{
  botId: string;
  sections: Array<{ key: string; content: string }>;
  tainted: boolean;
}>({
  kind: "sigo.bot-meta",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "current",
  initial: () => ({ botId: "", sections: [], tainted: false }),
  checkpointWhen: () => true,
});

/** Session-scoped index of currently parked tool tasks so `inspectBot` works seamlessly across engine reopen. */
const SigoParkedToolsDoc = defineDoc<{
  parked: Record<
    string,
    {
      botId: string;
      taskId: string;
      callId: string;
      toolName: string;
      signalKey: string;
      until?: number;
    }
  >;
}>({
  kind: "sigo.parked-tools",
  version: 1,
  scope: "session",
  initial: () => ({ parked: {} }),
  checkpointWhen: () => true,
});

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

const ZERO_USAGE = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

function toJsonValue(value: unknown): JsonValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return value;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : String(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => toJsonValue(item));
  }
  if (typeof value === "object") {
    const out: JsonObject = {};
    for (const [key, item] of Object.entries(value)) {
      if (item === undefined) continue;
      out[key] = toJsonValue(item);
    }
    return out;
  }
  if (typeof value === "bigint") {
    return value.toString();
  }
  return null;
}

function toJsonObject(value: Record<string, unknown>): JsonObject {
  const out: JsonObject = {};
  for (const [key, item] of Object.entries(value)) {
    if (item === undefined) continue;
    out[key] = toJsonValue(item);
  }
  return out;
}

function toBrainWakeState(wake: Wake): BrainWakeState {
  return {
    active: wake.active,
    ...(wake.at !== undefined && { nextWakeAt: wake.at }),
  };
}

function serializeCompactionMessages(messages: readonly Message[]): string {
  const lines: string[] = [];
  for (const message of messages) {
    if (message.role === "user") {
      const text = contentText(message.content).trim();
      if (text.length > 0) lines.push(`[User]: ${text}`);
    } else if (message.role === "assistant") {
      const text = message.content
        .flatMap((block) => (block.type === "text" ? [block.text] : []))
        .join("\n")
        .trim();
      if (text.length > 0) lines.push(`[Assistant]: ${text}`);
    } else if (message.role === "toolResult") {
      const text = contentText(message.content).trim();
      if (text.length > 0) lines.push(`[Tool ${message.toolName}]: ${text}`);
    }
  }
  return lines.join("\n");
}

function extractAssistantText(message: Message | undefined): string {
  if (!message || message.role !== "assistant") return "";
  return message.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("\n");
}

function extractLiveInputs(run: JsonValue | undefined): string[] {
  if (!run || typeof run !== "object" || Array.isArray(run)) return [];
  const inputs = run["inputs"];
  return Array.isArray(inputs)
    ? inputs.flatMap((id) => (typeof id === "number" ? [String(id)] : []))
    : [];
}

function extractPartialLiveText(
  generation: JsonValue | undefined,
): { attempt: number; text: string; thinking: boolean } | undefined {
  if (!generation || typeof generation !== "object" || Array.isArray(generation)) return;
  const attempt = generation["attempt"];
  if (typeof attempt !== "number") return;
  const message = generation["message"];
  if (!message || typeof message !== "object" || Array.isArray(message))
    return { attempt, text: "", thinking: false };
  const content = message["content"];
  if (!Array.isArray(content)) return { attempt, text: "", thinking: false };
  const parts: string[] = [];
  for (const block of content) {
    if (
      block &&
      typeof block === "object" &&
      !Array.isArray(block) &&
      block["type"] === "text" &&
      typeof block["text"] === "string"
    ) {
      parts.push(block["text"]);
    }
  }
  const tail = content.at(-1);
  const thinking =
    typeof tail === "object" &&
    tail !== null &&
    !Array.isArray(tail) &&
    tail["type"] === "thinking";
  return { attempt, text: parts.join("\n"), thinking };
}

function extractLiveTools(docs: Readonly<Record<string, JsonObject>>): Array<{
  callId: string;
  name: string;
  status: "pending" | "running" | "sleeping" | "waiting" | "done";
}> {
  const live = docs["pi.live"];
  if (!live || typeof live !== "object" || Array.isArray(live)) return [];
  const tools = live["tools"];
  if (!Array.isArray(tools)) return [];
  const out: Array<{
    callId: string;
    name: string;
    status: "pending" | "running" | "sleeping" | "waiting" | "done";
  }> = [];
  for (const item of tools) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const callId = item["callId"];
    const name = item["name"];
    const status = item["status"];
    if (
      typeof callId === "string" &&
      typeof name === "string" &&
      (status === "pending" ||
        status === "running" ||
        status === "sleeping" ||
        status === "waiting" ||
        status === "done")
    ) {
      out.push({ callId, name, status });
    }
  }
  return out;
}

function mergePromptSections(
  base: readonly BrainPromptSection[],
  overrides: readonly BrainPromptSection[],
): BrainPromptSection[] {
  const mapByKey = new Map<string, string>();
  for (const item of base) {
    if (item.content.trim().length > 0) mapByKey.set(item.key, item.content);
  }
  for (const item of overrides) {
    if (item.content.trim().length > 0) mapByKey.set(item.key, item.content);
  }
  return Array.from(mapByKey.entries()).map(([key, content]) => ({ key, content }));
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

  return {
    async ensureBotSession(
      botId: string,
      config: BrainBotConfig,
    ): Promise<{ readonly rebuiltFromSeed: boolean }> {
      const existingId = botToConversationId.get(botId);
      if (existingId !== undefined) {
        const existing = await harness.conversation(existingId, BACKGROUND_CONTEXT);
        if (existing) {
          await applyBotConfig(existing, botId, config);
          return { rebuiltFromSeed: false };
        }
      }

      const seed = options.recoverySeed?.loadSeed(botId);
      const rebuiltFromSeed = seed !== undefined;

      const seedSections: BrainPromptSection[] = [];
      if (seed?.soul) seedSections.push({ key: "soul", content: seed.soul });
      if (seed?.memory) seedSections.push({ key: "memory", content: seed.memory });
      if (seed?.compactionMirror) {
        seedSections.push({
          key: "compaction_mirror",
          content: renderCompactionMirrorSection(seed.compactionMirror),
        });
        lastMirrorByBot.set(botId, seed.compactionMirror);
      }
      const mergedSections = mergePromptSections(seedSections, config.sections ?? []);

      const resolvedModel =
        options.resolveBotModel?.(botId, config.model, config.modelSlot) ?? config.model;
      let createdProviderSessionId: string | undefined;
      const initialEpoch = seed?.compactionMirror?.compactionEpoch ?? 0;

      const conversation = await harness.createConversation(
        {
          ownership: { kind: "ownerless" },
          agent: {
            model: { provider: resolvedModel.provider, modelId: resolvedModel.modelId },
            extensions: resolveExtensions(config),
            ...(config.instructions !== undefined && { instructions: config.instructions }),
            ...(config.maxTurns !== undefined && { maxTurns: config.maxTurns }),
            ...(options.compactionKeepRecentTokens !== undefined && {
              compaction: { keepRecentTokens: options.compactionKeepRecentTokens },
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

      botToConversationId.set(botId, conversation.id);
      conversationToBotId.set(Number(conversation.id), botId);
      botCompactionEpochs.set(botId, initialEpoch);
      if (createdProviderSessionId) {
        providerSessionToBotId.set(createdProviderSessionId, botId);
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

    async configureBotSession(botId: string, config: BrainBotConfig): Promise<void> {
      const conversation = await requireConversation(botId);
      await applyBotConfig(conversation, botId, config);
    },

    async deleteBotSession(botId: string): Promise<void> {
      const existingId = botToConversationId.get(botId);
      if (existingId !== undefined) {
        const conversation = await harness.conversation(existingId, BACKGROUND_CONTEXT);
        if (conversation) {
          await conversation.abort(BACKGROUND_CONTEXT, { background: true });
        }
        botToConversationId.delete(botId);
        conversationToBotId.delete(Number(existingId));
        taintedConversations.delete(Number(existingId));
      }
      lastMirrorByBot.delete(botId);
      botCompactionEpochs.delete(botId);
      for (const [sessionId, ownerBotId] of providerSessionToBotId.entries()) {
        if (ownerBotId === botId) providerSessionToBotId.delete(sessionId);
      }
      await registryBinding.invalidateBotCliSessions(botId);
      await harness.commit(async (tx) => {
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

    async subscribeBotStream(
      botId: string,
      listener: (event: BrainStreamEvent) => void,
    ): Promise<() => Promise<void>> {
      const conversation = await requireConversation(botId);
      const watch = await conversation.watch(BACKGROUND_CONTEXT);
      let lastPartial = extractPartialLiveText(watch.value.docs["pi.live"]?.["generation"]);
      let inputs = extractLiveInputs(watch.value.docs["pi.live"]?.["run"]);
      let ownerSubmissionId = inputs[0];
      let replyAttempt = 0;
      const lastToolStatus = new Map<string, string>();
      for (const tool of extractLiveTools(watch.value.docs)) {
        lastToolStatus.set(tool.callId, tool.status);
      }

      watch.start(async (call) => {
        if (call.kind !== "value") return;
        const live = call.value.docs["pi.live"];
        const submissionIds = extractLiveInputs(live?.["run"]);
        const owner = submissionIds[0];
        if (owner !== ownerSubmissionId) {
          ownerSubmissionId = owner;
          lastPartial = undefined;
          lastToolStatus.clear();
        }
        const inputsChanged =
          inputs.length !== submissionIds.length ||
          inputs.some((id, index) => id !== submissionIds[index]);
        inputs = submissionIds;
        if (!owner) return;
        if (inputsChanged) {
          listener({ kind: "generation_inputs", botId, ownerSubmissionId: owner, submissionIds });
        }
        const partial = extractPartialLiveText(live?.["generation"]);
        if (
          partial &&
          (partial.attempt !== lastPartial?.attempt || partial.text !== lastPartial.text)
        ) {
          if (partial.attempt !== lastPartial?.attempt) replyAttempt += 1;
          listener({
            kind: "partial",
            botId,
            ownerSubmissionId: owner,
            partId: "reply",
            text: partial.text,
            attempt: replyAttempt,
          });
        }
        if (
          partial?.thinking &&
          (!lastPartial?.thinking || partial.attempt !== lastPartial.attempt)
        ) {
          listener({ kind: "thinking", botId, ownerSubmissionId: owner });
        }
        lastPartial = partial;
        const tools = extractLiveTools(call.value.docs);
        for (const tool of tools) {
          if (lastToolStatus.get(tool.callId) !== tool.status) {
            lastToolStatus.set(tool.callId, tool.status);
            listener({
              kind: "tool",
              botId,
              ownerSubmissionId: owner,
              callId: tool.callId,
              name: tool.name,
              status: tool.status,
            });
          }
        }
      });

      const stopCliActivity = registryBinding.subscribeCliActivity(botId, (activity) => {
        listener({ botId, ...activity, ...(ownerSubmissionId && { ownerSubmissionId }) });
      });
      return async () => {
        stopCliActivity();
        await watch.stop();
      };
    },

    async readLiveReply(botId: string, operationId: string): Promise<string | undefined> {
      const conversationId = botToConversationId.get(botId);
      if (conversationId === undefined) return undefined;
      const live = await harness.snapshot(LiveDoc, conversationId, BACKGROUND_CONTEXT);
      const firstInputId = live?.run?.inputs[0];
      const partial = extractPartialLiveText(live?.generation);
      if (firstInputId === undefined || !partial?.text) return undefined;

      // The first input owns the reply. Additional inputs can steer the same Pi run.
      const submission = await harness.submission(firstInputId, BACKGROUND_CONTEXT);
      const record = await submission?.status(BACKGROUND_CONTEXT);
      return record?.requestId === operationId ? partial.text : undefined;
    },

    async abortBotTurns(botIds: readonly string[]): Promise<void> {
      const conversationIds = new Set(
        botIds.map((botId) => botToConversationId.get(botId)).filter((id) => id !== undefined),
      );
      if (conversationIds.size === 0) return;

      // Mark interrupted work while scheduling is paused. Conversation.abort would
      // resume the whole scheduler before the other Bots have been reconciled.
      const { submissions, tasks } = await harness.inspect(BACKGROUND_CONTEXT);
      for (const submission of submissions) {
        if (submission.status === "queued" && conversationIds.has(submission.conversationId)) {
          await harness.abortSubmission(submission.id, BACKGROUND_CONTEXT);
        }
      }
      for (const { record } of tasks) {
        if (conversationIds.has(record.conversationId)) {
          await harness.abortTask(record.id, BACKGROUND_CONTEXT);
        }
      }
    },

    async submitEvent(request: BrainSubmissionRequest): Promise<BrainSubmissionHandle> {
      const conversation = await requireConversation(request.botId);
      const convNum = Number(conversation.id);
      const explicitTaint = request.metadata?.["tainted"];
      const contentTainted = hasUntrustedContentWrapper(request.content);
      if (explicitTaint === true || contentTainted) {
        taintedConversations.add(convNum);
        await harness.commit(async (tx) => {
          const meta = await tx.doc(SigoBotMetaDoc, conversation.id);
          meta.tainted = true;
        }, BACKGROUND_CONTEXT);
        await options.onTurnTainted?.(request.botId);
      } else if (explicitTaint === false) {
        taintedConversations.delete(convNum);
        await harness.commit(async (tx) => {
          const meta = await tx.doc(SigoBotMetaDoc, conversation.id);
          meta.tainted = false;
        }, BACKGROUND_CONTEXT);
      }
      const submission = await conversation.submit(
        {
          type: "input",
          content: request.content,
          requestId: request.operationId,
          ...(request.whenBusy !== undefined && { whenBusy: request.whenBusy }),
          ...(request.metadata !== undefined && {
            entry: { kind: "sigo.event", data: toJsonObject(request.metadata) },
          }),
        },
        BACKGROUND_CONTEXT,
      );

      let abortBoundary: EntryId | undefined;
      return {
        submissionId: String(submission.id),
        operationId: request.operationId,
        async wait(): Promise<BrainSubmissionOutcome> {
          const settled = await submission.wait(BACKGROUND_CONTEXT);
          if (settled.status === "done" && settled.type === "input") {
            const answerEntry = await conversation.commit(
              (tx) => tx.entry(AssistantEntry, settled.answer),
              BACKGROUND_CONTEXT,
            );
            const firstMessage = answerEntry?.model?.[0];
            return {
              status: "done",
              answerText: extractAssistantText(firstMessage),
              answerId: String(settled.answer),
            };
          }
          if (settled.status === "unanswered") {
            const detail =
              settled.detail === undefined
                ? undefined
                : typeof settled.detail === "string"
                  ? settled.detail
                  : JSON.stringify(settled.detail);
            let partialText: string | undefined;
            if (settled.reason === "aborted" && settled.entry !== undefined) {
              const failure = await conversation.commit(async (tx) => {
                const { runFailure } = await tx.doc(LiveDoc, conversation.id);
                if (runFailure?.inputs.includes(submission.id)) {
                  return { taskId: runFailure.taskId, first: runFailure.first };
                }
                return undefined;
              }, BACKGROUND_CONTEXT);
              if (failure) {
                // Retry attempts can leave older aborted entries in the same generation task.
                const query = { minEntryId: abortBoundary ?? failure.first ?? settled.entry };
                let cursor: Awaited<ReturnType<Conversation["entries"]>>["next"];
                do {
                  const page = await conversation.entries(query, 32, cursor, BACKGROUND_CONTEXT);
                  const assistant = page.items.find(
                    (entry) =>
                      entry.id !== abortBoundary &&
                      entry.kind === AssistantEntry.kind &&
                      entry.byTaskId === failure.taskId,
                  )?.model?.[0];
                  if (assistant) {
                    if (assistant.role === "assistant" && assistant.stopReason === "aborted") {
                      partialText = extractAssistantText(assistant);
                    }
                    break;
                  }
                  cursor = page.next;
                } while (cursor);
              }
            }
            return {
              status: "unanswered",
              reason: settled.reason,
              ...(partialText !== undefined && { partialText }),
              ...(detail !== undefined && { detail }),
            };
          }
          return { status: "done", answerText: "" };
        },
        async abort(options?: { readonly queuedOnly?: boolean }): Promise<string> {
          const result = await submission.abort(BACKGROUND_CONTEXT);
          if (options?.queuedOnly || result !== "already_placed") return result;

          // Match the owning generation before signalling it; a late Stop cannot abort a newer run.
          let previous: TaskId | undefined;
          while (true) {
            const target = await conversation.commit(async (tx) => {
              const { run } = await tx.doc(LiveDoc, conversation.id);
              if (!run?.inputs.includes(submission.id)) return undefined;
              return { taskId: run.taskId, lastEntry: await tx.latestEntryId(conversation.id) };
            }, BACKGROUND_CONTEXT);
            if (!target || target.taskId === previous) return "settled";
            abortBoundary = target.lastEntry;
            if ((await harness.abortTask(target.taskId, BACKGROUND_CONTEXT)) === "marked") {
              return "aborted";
            }
            previous = target.taskId;
          }
        },
      };
    },

    async deliverSignal(request: BrainSignalRequest): Promise<BrainSignalResult> {
      const inspection = await harness.inspect(BACKGROUND_CONTEXT);
      const match = inspection.tasks.find((item) => String(item.record.id) === request.taskId);
      if (!match) {
        return "not_found";
      }
      return harness.signal(
        match.record.id,
        SigoToolWakeSignal,
        request.signalKey,
        { payload: toJsonObject(request.payload) },
        BACKGROUND_CONTEXT,
      );
    },

    async compact(
      botId: string,
      instructions?: string,
    ): Promise<CompactionMirrorRecord | undefined> {
      const conversation = await requireConversation(botId);
      const taskId = await conversation.compact(instructions, BACKGROUND_CONTEXT);
      const settled = await harness.waitForTask(taskId, BACKGROUND_CONTEXT);
      if (
        settled.state.outcome.status === "completed" &&
        settled.state.outcome.result.submissionId !== undefined
      ) {
        const sub = await harness.submission(
          settled.state.outcome.result.submissionId,
          BACKGROUND_CONTEXT,
        );
        if (sub) {
          await sub.wait(BACKGROUND_CONTEXT);
        }
      }

      const mirror = options.compactionMirror?.getLatest(botId) ?? lastMirrorByBot.get(botId);
      if (mirror) {
        await harness.commit(async (tx) => {
          const botRegistry = await tx.doc(SigoBotRegistryDoc);
          const entry = botRegistry.bots[botId];
          if (entry) {
            entry.compactionEpoch = mirror.compactionEpoch;
          }
        }, BACKGROUND_CONTEXT);
      }
      return mirror;
    },

    getWakeState(): BrainWakeState {
      return toBrainWakeState(harness.wake());
    },

    async inspectBot(botId: string): Promise<BrainBotInspection> {
      const convId = botToConversationId.get(botId);
      const inspection = await harness.inspect(BACKGROUND_CONTEXT);
      const parkedDoc = await harness.snapshot(SigoParkedToolsDoc, BACKGROUND_CONTEXT);
      const botRegistry = await harness.snapshot(SigoBotRegistryDoc, BACKGROUND_CONTEXT);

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

    resume(): void {
      harness.resume();
    },

    async waitForIdle(botId?: string): Promise<void> {
      if (botId !== undefined) {
        if (!botToConversationId.has(botId)) return;
        const conversation = await requireConversation(botId);
        await conversation.waitForIdle(BACKGROUND_CONTEXT);
        return;
      }
      await harness.waitForIdle(BACKGROUND_CONTEXT);
    },

    async close(): Promise<void> {
      await harness.close(BACKGROUND_CONTEXT);
    },
  };
}
