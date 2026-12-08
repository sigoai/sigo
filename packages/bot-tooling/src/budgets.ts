import type { BotToolOutputLimits } from "./tool-pack.ts";

/** Resolved non-optional tool output retention limits. */
export interface ResolvedToolOutputBudget {
  readonly maxBytes: number;
  readonly maxLines: number;
  readonly retain: "head" | "tail";
}

/** Default output retention budget applied when a tool omits `outputLimits`. */
export const DEFAULT_TOOL_OUTPUT_BUDGET: ResolvedToolOutputBudget = {
  maxBytes: 32_768,
  maxLines: 500,
  retain: "tail",
};

/** Input metrics for computing a Bot turn's context budget and compaction triggers. */
export interface ContextBudgetInput {
  readonly contextWindow: number;
  readonly reserveTokens: number;
  readonly systemTokens: number;
  readonly toolSchemaTokens: number;
  readonly usedTokens: number;
  /** Optional margin below blocking threshold where background compaction begins (default 0). */
  readonly backgroundThresholdTokens?: number;
}

/** Computed context headroom and compaction trigger flags. */
export interface ContextBudgetResult {
  readonly availableForMessages: number;
  readonly remainingTokens: number;
  readonly utilizationRatio: number;
  readonly shouldCompactBackground: boolean;
  readonly shouldCompactBlocking: boolean;
}

/** Result of UTF-8-safe head/tail tool output truncation. */
export interface TruncatedToolOutput {
  readonly text: string;
  readonly truncated: boolean;
  readonly droppedBytes: number;
  readonly droppedLines: number;
}

/** Conservative UTF-8 byte-based token estimate (~4 UTF-8 bytes per token). */
export function estimateTokens(text: string): number {
  if (text.length === 0) return 0;
  return Math.ceil(Buffer.byteLength(text, "utf8") / 4);
}

/** Compute remaining message token budget and background/blocking compaction flags. */
export function computeContextBudget(input: ContextBudgetInput): ContextBudgetResult {
  const availableForMessages = Math.max(
    0,
    input.contextWindow - input.reserveTokens - input.systemTokens - input.toolSchemaTokens,
  );
  const remainingTokens = availableForMessages - input.usedTokens;
  const utilizationRatio =
    availableForMessages === 0
      ? 1
      : Math.min(1, Math.max(0, input.usedTokens / availableForMessages));
  const backgroundMargin = Math.max(0, input.backgroundThresholdTokens ?? 0);
  const shouldCompactBlocking = remainingTokens <= 0;
  const shouldCompactBackground =
    shouldCompactBlocking || (backgroundMargin > 0 && remainingTokens <= backgroundMargin);

  return {
    availableForMessages,
    remainingTokens,
    utilizationRatio,
    shouldCompactBackground,
    shouldCompactBlocking,
  };
}

/** Resolve partial tool output limits against safe defaults. */
export function computeToolOutputBudget(
  limits: BotToolOutputLimits = {},
): ResolvedToolOutputBudget {
  return {
    maxBytes: Math.max(1, Math.trunc(limits.maxBytes ?? DEFAULT_TOOL_OUTPUT_BUDGET.maxBytes)),
    maxLines: Math.max(1, Math.trunc(limits.maxLines ?? DEFAULT_TOOL_OUTPUT_BUDGET.maxLines)),
    retain: limits.retain ?? DEFAULT_TOOL_OUTPUT_BUDGET.retain,
  };
}

function sliceUtf8BytesHead(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
  let bytes = 0;
  let out = "";
  for (const ch of text) {
    const size = Buffer.byteLength(ch, "utf8");
    if (bytes + size > maxBytes) break;
    out += ch;
    bytes += size;
  }
  return out;
}

function sliceUtf8BytesTail(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
  const chars = Array.from(text);
  let bytes = 0;
  let start = chars.length;
  for (let i = chars.length - 1; i >= 0; i -= 1) {
    const ch = chars[i] ?? "";
    const size = Buffer.byteLength(ch, "utf8");
    if (bytes + size > maxBytes) break;
    bytes += size;
    start = i;
  }
  return chars.slice(start).join("");
}

/** Bound tool output by line count and UTF-8 byte count without splitting multi-byte code points. */
export function truncateToolOutput(
  text: string,
  limits: BotToolOutputLimits = {},
): TruncatedToolOutput {
  const budget = computeToolOutputBudget(limits);
  const totalBytes = Buffer.byteLength(text, "utf8");
  const lines = text.match(/[^\n]*\n|[^\n]+$/g) ?? [];

  if (lines.length <= budget.maxLines && totalBytes <= budget.maxBytes) {
    return {
      text,
      truncated: false,
      droppedBytes: 0,
      droppedLines: 0,
    };
  }

  const kept: string[] = [];
  let keptBytes = 0;

  if (budget.retain === "head") {
    for (const line of lines) {
      if (kept.length >= budget.maxLines) break;
      const lineBytes = Buffer.byteLength(line, "utf8");
      if (keptBytes + lineBytes > budget.maxBytes) {
        if (kept.length === 0) {
          const partial = sliceUtf8BytesHead(line, budget.maxBytes);
          kept.push(partial);
          keptBytes += Buffer.byteLength(partial, "utf8");
        }
        break;
      }
      kept.push(line);
      keptBytes += lineBytes;
    }
  } else {
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      if (kept.length >= budget.maxLines) break;
      const line = lines[i] ?? "";
      const lineBytes = Buffer.byteLength(line, "utf8");
      if (keptBytes + lineBytes > budget.maxBytes) {
        if (kept.length === 0) {
          const partial = sliceUtf8BytesTail(line, budget.maxBytes);
          kept.push(partial);
          keptBytes += Buffer.byteLength(partial, "utf8");
        }
        break;
      }
      kept.unshift(line);
      keptBytes += lineBytes;
    }
  }

  const result = kept.join("");
  const resultBytes = Buffer.byteLength(result, "utf8");
  const droppedLines = Math.max(0, lines.length - kept.length);
  return {
    text: result,
    truncated: true,
    droppedBytes: Math.max(0, totalBytes - resultBytes),
    droppedLines,
  };
}
