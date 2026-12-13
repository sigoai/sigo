import type { CoreRawTerminal } from "@sigo/environment/server";
import { z } from "zod";

const freshTerminalFactSchema = z
  .object({
    state: z.enum(["live", "finished"]).optional(),
    exit_code: z.number().nullable().optional(),
    status: z
      .object({
        state: z.string().nullable().optional(),
        msg: z.string().nullable().optional(),
        turn: z.number().nullable().optional(),
        status_ms: z.number().nullable().optional(),
      })
      .passthrough()
      .nullable()
      .optional(),
  })
  .passthrough();

/** Overlay a freshly read `terminal.get` fact on the delta fact that triggered the check. */
export function mergeFreshTerminalFact(base: CoreRawTerminal, fresh: unknown): CoreRawTerminal {
  const parsed = freshTerminalFactSchema.safeParse(fresh);
  if (!parsed.success) return base;
  const rawStatus = parsed.data.status;
  const normalizedStatus =
    rawStatus === undefined
      ? undefined
      : rawStatus === null
        ? null
        : {
            ...rawStatus,
            ...(typeof rawStatus.state === "string"
              ? { state: rawStatus.state }
              : { state: undefined }),
            ...(typeof rawStatus.msg === "string" ? { msg: rawStatus.msg } : { msg: undefined }),
            ...(typeof rawStatus.turn === "number"
              ? { turn: rawStatus.turn }
              : { turn: undefined }),
            ...(typeof rawStatus.status_ms === "number"
              ? { status_ms: rawStatus.status_ms }
              : { status_ms: undefined }),
          };
  return {
    ...base,
    ...(parsed.data.state !== undefined && { state: parsed.data.state }),
    ...(parsed.data.exit_code !== undefined && { exit_code: parsed.data.exit_code }),
    ...(normalizedStatus !== undefined && { status: normalizedStatus }),
  };
}

export interface TerminalStatusFact {
  readonly state: string | undefined;
  readonly msg: string | undefined;
  readonly turn: number;
  readonly statusMs: number | undefined;
}

/** Normalize the core's loosely typed terminal status fields. */
export function readTerminalStatus(raw: CoreRawTerminal): TerminalStatusFact {
  const rec = raw as Record<string, unknown>;
  const status =
    typeof raw.status === "object" && raw.status !== null
      ? (raw.status as Record<string, unknown>)
      : undefined;
  const state = typeof status?.["state"] === "string" ? status["state"] : undefined;
  const msg = typeof status?.["msg"] === "string" ? status["msg"] : undefined;
  const turn = typeof rec["turn"] === "number" ? rec["turn"] : 0;
  const statusMs = typeof rec["status_ms"] === "number" ? rec["status_ms"] : undefined;
  return { state, msg, turn, statusMs };
}
