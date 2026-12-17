import { z } from "zod";

import { referencePart } from "./projected-terminal-reference.ts";

/** Program running in a projected terminal (matches `terminalProgramSchema` in `@sigo/terminals/contract`). */
export const projectedTerminalProgramSchema: z.ZodObject<{
  key: z.ZodString;
  name: z.ZodString;
  agent: z.ZodBoolean;
}> = z.object({
  key: z.string().max(256),
  name: z.string().max(256),
  agent: z.boolean(),
});
export type ProjectedTerminalProgram = z.infer<typeof projectedTerminalProgramSchema>;

/** Label on a Codex Sigo launched with its Chat hook: the launch token the hook reports under (ADR-0012). */
export const CODEX_CHAT_LABEL: string = "sigo.codex-chat";
/** Label on a Claude Code Sigo launched with its permission hook: the launch token the hook reports under (decision 0141). */
export const CLAUDE_CHAT_LABEL: string = "sigo.claude-chat";
/** Label on a terminal Sigo launched running the Chat bridge (`sigo chat <agent>`): the bridge agent (ADR-0012). */
export const CHAT_BRIDGE_LABEL: string = "sigo.chat-bridge";

/** Whether Sigo launched the terminal's agent with a Chat source: the Codex hook or the Chat bridge (`chatHook`). */
export function launchedWithChat(
  labels: Readonly<Record<string, string>> | null | undefined,
): boolean {
  return Boolean(labels?.[CODEX_CHAT_LABEL] || labels?.[CHAT_BRIDGE_LABEL]);
}

/** Core terminal label attached to per-root Scratch terminals, storing the canonical Files root path as its value (Decision 0113). */
export const SCRATCH_TERMINAL_LABEL = "sigo.scratch";

/** Readonly Scratch metadata derived server-side from the `sigo.scratch` label without exposing raw core labels to clients. */
export const projectedTerminalScratchSchema: z.ZodObject<{
  root: z.ZodString;
  foregroundBusy: z.ZodOptional<z.ZodBoolean>;
}> = z.object({
  root: z.string().min(1).max(4096),
  /** Whether a live Scratch terminal currently has a foreground process distinct from its root shell (including child shells and shell scripts). */
  foregroundBusy: z.boolean().optional(),
});
export type ProjectedTerminalScratch = z.infer<typeof projectedTerminalScratchSchema>;

export interface ScratchForegroundFacts {
  readonly state: "live" | "finished";
  readonly pid?: number | null | undefined;
  readonly argv?: readonly string[] | undefined;
  readonly foreground?:
    | {
        readonly pid?: number | null | undefined;
        readonly argv?: readonly string[] | undefined;
      }
    | null
    | undefined;
  readonly program?: Pick<ProjectedTerminalProgram, "key"> | undefined;
}

function sameArgv(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index += 1) {
    if (a[index] !== b[index]) return false;
  }
  return true;
}

/**
 * Derive whether a Scratch terminal has an active foreground process distinct from its root shell:
 * prefers comparing foreground PID against root terminal PID (catching child shells and shell scripts like `sh -c "sleep 100"` or `bash ./dev.sh`),
 * falls back to comparing foreground argv against root argv when PIDs are absent, and finally falls back to `program.key !== "shell"`.
 */
export function deriveScratchForegroundBusy(facts: ScratchForegroundFacts): boolean | undefined {
  if (facts.state !== "live") return false;
  if (facts.foreground === null) return false;
  if (facts.foreground === undefined) return undefined;
  if (facts.pid != null && facts.foreground.pid != null) {
    return facts.foreground.pid !== facts.pid;
  }
  if (facts.foreground.argv?.length && facts.argv?.length) {
    return !sameArgv(facts.foreground.argv, facts.argv);
  }
  if (facts.program !== undefined) {
    return facts.program.key !== "shell";
  }
  return false;
}

/** Derive readonly Scratch metadata from core terminal labels; returns undefined when unset, cleared, or over the path limit. */
export function scratchMetadataFromLabels(
  labels: Readonly<Record<string, string>> | undefined,
  facts?: ScratchForegroundFacts,
): ProjectedTerminalScratch | undefined {
  const root = labels?.[SCRATCH_TERMINAL_LABEL];
  if (!root || root.length > 4096) return undefined;
  if (!facts) return { root };
  const foregroundBusy = deriveScratchForegroundBusy(facts);
  return foregroundBusy === undefined ? { root } : { root, foregroundBusy };
}

/** Single terminal entry in the projection (matches `terminalSchema` in `@sigo/terminals/contract`). */
export const projectedTerminalSchema: z.ZodObject<{
  terminalId: z.ZodString;
  name: z.ZodDefault<z.ZodNullable<z.ZodString>>;
  title: z.ZodDefault<z.ZodString>;
  state: z.ZodEnum<{ live: "live"; finished: "finished" }>;
  cwd: z.ZodOptional<z.ZodString>;
  exitCode: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
  finishedAt: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
  program: z.ZodOptional<typeof projectedTerminalProgramSchema>;
  chatHook: z.ZodOptional<z.ZodLiteral<true>>;
  scratch: z.ZodOptional<typeof projectedTerminalScratchSchema>;
}> = z.object({
  terminalId: referencePart,
  name: z.string().nullable().default(null),
  title: z.string().default(""),
  state: z.enum(["live", "finished"]),
  cwd: z.string().max(4096).optional(),
  exitCode: z.number().int().nullable().optional(),
  finishedAt: z.number().int().nonnegative().nullable().optional(),
  program: projectedTerminalProgramSchema.optional(),
  /** Sigo launched this Codex with its Chat hook, so Chat can follow it; a Codex typed into a terminal cannot be. */
  chatHook: z.literal(true).optional(),
  scratch: projectedTerminalScratchSchema.optional(),
});
export type ProjectedTerminal = z.infer<typeof projectedTerminalSchema>;
