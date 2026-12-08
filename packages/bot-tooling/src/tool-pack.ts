import { z } from "zod";

/** Canonical side-effect classifications for Bot tools. */
export type BuiltinToolEffect = "read" | "own_write" | "external_send";

/** Open tool effect union allowing capability contexts to declare custom effect tags. */
export type ToolEffect = BuiltinToolEffect | (string & {});

/** Output retention limits for bounding tool responses before entering model context. */
export interface BotToolOutputLimits {
  readonly maxBytes?: number;
  readonly maxLines?: number;
  readonly retain?: "head" | "tail";
}

/** Wake information provided when a parked tool resumes. */
export interface BotToolWakeInfo {
  readonly reason: "signal" | "expired";
  readonly signalKey?: string;
  readonly payload?: Record<string, unknown>;
}

/** Execution context injected into every Bot tool invocation. */
export interface BotToolContext {
  readonly botId: string;
  readonly callId: string;
  readonly taskId: string;
  readonly tainted: boolean;
  readonly wake?: BotToolWakeInfo;
  readonly checkpoint?: Record<string, unknown>;
  now(): number;
}

/** Post-tool execution controls returned alongside a tool result. */
export interface BotToolControl {
  readonly terminate?: boolean;
  readonly handoff?: string;
}

/** Completed tool result returned to the Bot brain. */
export interface BotToolResult {
  readonly kind?: "result";
  readonly text: string;
  readonly isError?: boolean;
  readonly tainted?: boolean;
  readonly details?: Record<string, unknown>;
  readonly control?: BotToolControl;
}

/** Durable suspension request parking a tool call until a signal arrives or a deadline expires. */
export interface BotToolPark {
  readonly kind: "park";
  readonly signalKey: string;
  readonly until?: number;
  readonly checkpoint?: Record<string, unknown>;
}

/** Typed Bot tool declaration registered in a `BotToolPack`. */
export interface BotToolDefinition<TInput = unknown> {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: z.ZodType<TInput>;
  readonly effect: ToolEffect;
  readonly deferred?: boolean;
  readonly replay?: "safe" | "unsafe";
  readonly outputLimits?: BotToolOutputLimits;
  execute(input: TInput, context: BotToolContext): Promise<BotToolResult | BotToolPark>;
  cancel?(input: TInput, context: BotToolContext): Promise<void>;
}

/** Erased Bot tool declaration stored inside a `BotToolPack` or registry. */
export interface AnyBotToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: z.ZodType;
  readonly effect: ToolEffect;
  readonly deferred?: boolean;
  readonly replay?: "safe" | "unsafe";
  readonly outputLimits?: BotToolOutputLimits;
  execute(input: unknown, context: BotToolContext): Promise<BotToolResult | BotToolPark>;
  cancel?(input: unknown, context: BotToolContext): Promise<void>;
}

/** Named collection of Bot tools contributed by one capability context. */
export interface BotToolPack {
  readonly name: string;
  readonly description: string;
  readonly instructions?: string;
  readonly tools: readonly AnyBotToolDefinition[];
}

/** Registry composing multiple `BotToolPack`s with duplicate-name protection. */
export interface BotToolPackRegistry {
  register(pack: BotToolPack): void;
  unregister(packName: string): void;
  getPack(name: string): BotToolPack | undefined;
  listPacks(): readonly BotToolPack[];
  getTool(name: string): AnyBotToolDefinition | undefined;
  listTools(packNames?: readonly string[]): readonly AnyBotToolDefinition[];
}

/** Define a strongly typed Bot tool and normalize its input validation boundary. */
export function defineBotTool<TInput>(definition: BotToolDefinition<TInput>): AnyBotToolDefinition {
  return {
    name: definition.name,
    description: definition.description,
    inputSchema: definition.inputSchema,
    effect: definition.effect,
    ...(definition.deferred !== undefined && { deferred: definition.deferred }),
    ...(definition.replay !== undefined && { replay: definition.replay }),
    ...(definition.outputLimits !== undefined && { outputLimits: definition.outputLimits }),
    async execute(input: unknown, context: BotToolContext): Promise<BotToolResult | BotToolPark> {
      const parsed = definition.inputSchema.parse(input);
      return definition.execute(parsed, context);
    },
    ...(definition.cancel !== undefined && {
      async cancel(input: unknown, context: BotToolContext): Promise<void> {
        const parsed = definition.inputSchema.parse(input);
        if (definition.cancel) {
          await definition.cancel(parsed, context);
        }
      },
    }),
  };
}

/** Define a `BotToolPack` grouping related tools under one namespace. */
export function defineBotToolPack(pack: BotToolPack): BotToolPack {
  const seen = new Set<string>();
  for (const tool of pack.tools) {
    if (seen.has(tool.name)) {
      throw new Error(`Duplicate tool "${tool.name}" inside pack "${pack.name}".`);
    }
    seen.add(tool.name);
  }
  return pack;
}

/** Convert a Bot tool's Zod input schema into a JSON Schema object suitable for LLM tool definitions. */
export function toolInputJsonSchema(tool: AnyBotToolDefinition): Record<string, unknown> {
  const raw: unknown = z.toJSONSchema(tool.inputSchema);
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return { type: "object", properties: {} };
  }
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (key === "$schema") continue;
    result[key] = value;
  }
  return result;
}

/** Create a registry for composing `BotToolPack`s across capability contexts. */
export function createBotToolPackRegistry(): BotToolPackRegistry {
  const packs = new Map<string, BotToolPack>();
  const toolOwners = new Map<string, string>();
  const tools = new Map<string, AnyBotToolDefinition>();

  return {
    register(pack: BotToolPack): void {
      if (packs.has(pack.name)) {
        throw new Error(`Duplicate BotToolPack name: "${pack.name}".`);
      }
      for (const tool of pack.tools) {
        const existingOwner = toolOwners.get(tool.name);
        if (existingOwner !== undefined) {
          throw new Error(
            `Duplicate tool "${tool.name}" in pack "${pack.name}" (already registered by "${existingOwner}").`,
          );
        }
      }
      packs.set(pack.name, pack);
      for (const tool of pack.tools) {
        toolOwners.set(tool.name, pack.name);
        tools.set(tool.name, tool);
      }
    },

    unregister(packName: string): void {
      const existing = packs.get(packName);
      if (!existing) return;
      packs.delete(packName);
      for (const tool of existing.tools) {
        if (toolOwners.get(tool.name) === packName) {
          toolOwners.delete(tool.name);
          tools.delete(tool.name);
        }
      }
    },

    getPack(name: string): BotToolPack | undefined {
      return packs.get(name);
    },

    listPacks(): readonly BotToolPack[] {
      return Array.from(packs.values());
    },

    getTool(name: string): AnyBotToolDefinition | undefined {
      return tools.get(name);
    },

    listTools(packNames?: readonly string[]): readonly AnyBotToolDefinition[] {
      if (!packNames) {
        return Array.from(tools.values());
      }
      const selected: AnyBotToolDefinition[] = [];
      for (const name of packNames) {
        const pack = packs.get(name);
        if (!pack) continue;
        selected.push(...pack.tools);
      }
      return selected;
    },
  };
}
