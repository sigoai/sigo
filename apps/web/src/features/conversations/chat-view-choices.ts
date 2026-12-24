import type { TerminalReference } from "@sigo/terminals/contract";
import { z } from "zod";

import {
  paletteAccountKey,
  paletteOriginKey,
  type PaletteAccount,
} from "../preferences/palette-account.ts";

// Which terminals the user reads as Chat, and with how much detail. Ids only, one list for each Service and account in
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

const keyOf = (account: PaletteAccount) => PREFIX + paletteAccountKey(account);

function read(key: string): Choices {
  try {
    const raw = localStorage.getItem(key);
    return (raw && choicesSchema.safeParse(JSON.parse(raw)).data) || [];
  } catch {
    // Unreadable storage or a damaged value holds no choice.
    return [];
  }
}

function write(key: string, choices: Choices): void {
  try {
    if (choices.length > 0) localStorage.setItem(key, JSON.stringify(choices));
    else localStorage.removeItem(key);
  } catch {
    // Without storage the next page starts in Terminal.
  }
}

/** The lists of every account of a Service. */
function keysOf(origin: string): string[] {
  const prefix = PREFIX + paletteOriginKey(origin);
  try {
    return Array.from(
      { length: localStorage.length },
      (_, at) => localStorage.key(at) ?? "",
    ).filter((key) => key.startsWith(prefix));
  } catch {
    // Unavailable storage holds nothing to remove.
    return [];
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

export function readChatView(
  account: PaletteAccount,
  reference: TerminalReference,
): ChatViewChoice {
  const found = read(keyOf(account)).find((choice) => names(choice, reference));
  return found ? { chat: found.chat, detailed: found.detailed } : DEFAULT;
}

export function recordChatView(
  account: PaletteAccount,
  reference: TerminalReference,
  { chat, detailed }: ChatViewChoice,
): void {
  const key = keyOf(account);
  const others = read(key).filter((choice) => !names(choice, reference));
  const { environmentId, coreId, terminalId } = reference;
  if (chat || detailed)
    others.push({ terminal: [environmentId, coreId, terminalId], chat, detailed });
  write(key, others.slice(-MAX_CHAT_VIEWS));
}

/** Signing out: no account of the Service keeps a choice on this browser. */
export function clearChatViews(origin: string): void {
  for (const key of keysOf(origin)) write(key, []);
}

/** Lost access to a computer: nothing here names it any more. */
export function forgetComputerChatViews(origin: string, environmentId: string): void {
  for (const key of keysOf(origin))
    write(
      key,
      read(key).filter(({ terminal }) => terminal[0] !== environmentId),
    );
}
