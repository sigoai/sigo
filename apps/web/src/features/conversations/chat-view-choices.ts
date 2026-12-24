import type { TerminalReference } from "@sigo/terminals/contract";
import { z } from "zod";

// Which terminals the user reads as Chat, and with how much detail. Ids only, one list for each Service in
// `localStorage`, newest last. An expired session keeps it; signing out clears it.

const PREFIX = "sigo:chat-views:v1:";
/** Terminals come and go, so the oldest choices leave. */
export const MAX_CHAT_VIEWS = 200;

export interface ChatViewChoice {
  readonly chat: boolean;
  /** Detailed instead of Normal (decision 0150). */
  readonly detailed: boolean;
}

const DEFAULT: ChatViewChoice = { chat: false, detailed: false };

const id = z.string().min(1).max(256);
const choicesSchema = z
  .array(
    z.object({
      terminal: z.tuple([id, id, id]),
      chat: z.boolean(),
      detailed: z.boolean(),
    }),
  )
  .max(MAX_CHAT_VIEWS);
type Choices = z.infer<typeof choicesSchema>;

const keyOf = (origin: string) => PREFIX + encodeURIComponent(origin);

function read(origin: string): Choices {
  try {
    const raw = localStorage.getItem(keyOf(origin));
    return (raw && choicesSchema.safeParse(JSON.parse(raw)).data) || [];
  } catch {
    // Unreadable storage or a damaged value holds no choice.
    return [];
  }
}

function write(origin: string, choices: Choices): void {
  try {
    if (choices.length > 0) localStorage.setItem(keyOf(origin), JSON.stringify(choices));
    else localStorage.removeItem(keyOf(origin));
  } catch {
    // Without storage the next page starts in Terminal.
  }
}

function names({ terminal }: Choices[number], reference: TerminalReference): boolean {
  const [environmentId, coreId, terminalId] = terminal;
  return (
    environmentId === reference.environmentId &&
    coreId === reference.coreId &&
    terminalId === reference.terminalId
  );
}

export function readChatView(origin: string, reference: TerminalReference): ChatViewChoice {
  const found = read(origin).find((choice) => names(choice, reference));
  return found ? { chat: found.chat, detailed: found.detailed } : DEFAULT;
}

export function recordChatView(
  origin: string,
  reference: TerminalReference,
  { chat, detailed }: ChatViewChoice,
): void {
  const others = read(origin).filter((choice) => !names(choice, reference));
  const { environmentId, coreId, terminalId } = reference;
  if (chat || detailed)
    others.push({ terminal: [environmentId, coreId, terminalId], chat, detailed });
  write(origin, others.slice(-MAX_CHAT_VIEWS));
}

/** Signing out: the Service keeps no choice on this browser. */
export function clearChatViews(origin: string): void {
  write(origin, []);
}

/** Lost access to a computer: nothing here names it any more. */
export function forgetComputerChatViews(origin: string, environmentId: string): void {
  write(
    origin,
    read(origin).filter(({ terminal }) => terminal[0] !== environmentId),
  );
}
