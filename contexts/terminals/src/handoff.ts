import { z } from "zod";

import { terminalReferenceSchema, type TerminalReference } from "./reference.ts";

// Handoff (ADR-0007): when desktop focus stays on a terminal longer than HANDOFF_DWELL_MS, and the computer then locks or idles past
// HANDOFF_IDLE_MS, it counts as "left"; for HANDOFF_TTL_MS afterwards the Inbox stream carries a handoff entry so mobile Inbox shows
// "Just left <computer> · continue <terminal>". The entry disappears once opened on another device or upon returning to the computer.

/** Minimum focus dwell time to produce a handoff on departure; brief glances do not qualify. */
export const HANDOFF_DWELL_MS: number = 30_000;
/** System idle duration considered away (screen lock counts immediately). */
export const HANDOFF_IDLE_MS: number = 5 * 60_000;
/** How long the handoff entry remains after departure. */
export const HANDOFF_TTL_MS: number = 2 * 60 * 60_000;

/** Handoff entry in the Inbox stream: the terminal focused when leaving the computer. Mobile looks up the computer name from "My computers". */
export interface Handoff {
  reference: TerminalReference;
  /** Terminal title: uses `status.title` for agents, otherwise falls back through terminal name, terminal title, and address. */
  title: string;
  /** Time when the user left the computer (ms). */
  leftAt: number;
  /** Time when this entry expires (ms). */
  expiresAt: number;
}

const timestamp = z.number().int().nonnegative();

export const handoffSchema: z.ZodType<Handoff> = z.object({
  reference: terminalReferenceSchema,
  title: z.string().max(64 * 1024),
  leftAt: timestamp,
  expiresAt: timestamp,
});

/** Handoff reporting endpoints (ADR-0007, ADR-0014): open only to the Local owner. */
export const HANDOFF_PATHS: {
  readonly focus: "/api/handoff/focus";
  readonly presence: "/api/handoff/presence";
} = {
  focus: "/api/handoff/focus",
  presence: "/api/handoff/presence",
};

/**
 * Local owner reports the last focused terminal (`POST /api/handoff/focus`, ADR-0014): null when no terminal is focused,
 * `since` is the focus start timestamp (ms). After Host daemon restarts, the client re-reports with the original `since` so the handoff outcome stays the same.
 */
export interface HandoffFocus {
  terminal: Pick<TerminalReference, "coreId" | "address"> | null;
  since: number;
}

export const handoffFocusSchema: z.ZodType<HandoffFocus> = z.object({
  terminal: terminalReferenceSchema.pick({ coreId: true, address: true }).nullable(),
  since: timestamp,
});

/** Local owner reports computer lock/idle (away) or user return, along with the event timestamp (`POST /api/handoff/presence`). */
export interface HandoffPresence {
  away: boolean;
  at: number;
}

export const handoffPresenceSchema: z.ZodType<HandoffPresence> = z.object({
  away: z.boolean(),
  at: timestamp,
});
