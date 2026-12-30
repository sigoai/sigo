import type { ChatTerminal } from "@sigo/conversations/client";

import type { PickedPicture } from "../picture-sources.ts";
import type { TerminalDraftStore, TerminalDraftTarget } from "../terminal-drafts.ts";
import { matchChatChoice, type ComposeChoice } from "./compose-models.ts";

/** An agent that asks something first, such as whether it may trust the folder, takes this long at most. */
const READY_MS = 120_000;

export interface InitialChatSettings {
  readonly model?: ComposeChoice | undefined;
  readonly effort?: ComposeChoice | undefined;
}

/** Resolves once the agent takes messages; false when it did not in time. */
function takesMessages(chat: Pick<ChatTerminal, "store">): Promise<boolean> {
  return new Promise((resolve) => {
    const done = (ready: boolean) => {
      clearTimeout(timer);
      unsubscribe();
      resolve(ready);
    };
    const look = () => {
      const { connection, state } = chat.store.getState();
      if (connection === "ended") done(false);
      else if (connection === "live" && state?.mayType) done(true);
    };
    const timer = setTimeout(() => done(false), READY_MS);
    const unsubscribe = chat.store.subscribe(look);
    look();
  });
}

async function applyInitialSettings(
  chat: Partial<Pick<ChatTerminal, "readChoices" | "set">>,
  settings: InitialChatSettings | undefined,
): Promise<void> {
  if (!settings || !chat.readChoices || !chat.set) return;
  const entries: readonly (readonly ["model" | "effort", ComposeChoice | undefined])[] = [
    ["model", settings.model],
    ["effort", settings.effort],
  ];
  for (const [id, wanted] of entries) {
    if (!wanted) continue;
    const { choices } = await chat.readChoices(id);
    const matched = matchChatChoice(choices, wanted);
    if (matched && !matched.current) await chat.set(id, matched.id);
  }
}

/**
 * Sends what was written for a new agent as soon as it listens. Until then the words stand in its message field, so
 * they are not lost when it never does, and whoever changes or sends them there is not answered twice.
 */
export async function sendFirstMessage({
  chat,
  drafts,
  target,
  text,
  pictures,
  settings,
}: {
  readonly chat: Pick<ChatTerminal, "store" | "watch" | "send" | "putImage"> &
    Partial<Pick<ChatTerminal, "readChoices" | "set">>;
  readonly drafts: Pick<TerminalDraftStore, "get" | "set" | "clear">;
  readonly target: TerminalDraftTarget;
  readonly text: string;
  readonly pictures: readonly PickedPicture[];
  readonly settings?: InitialChatSettings | undefined;
}): Promise<void> {
  drafts.set(target, "chat", text);
  const unwatch = chat.watch(0);
  try {
    if (!(await takesMessages(chat)) || drafts.get(target, "chat") !== text) return;
    await applyInitialSettings(chat, settings);
    if (drafts.get(target, "chat") !== text) return;
    const snapshot = chat.store.getState();
    if (
      !(snapshot.connection === "live" && snapshot.state?.mayType) &&
      !(await takesMessages(chat))
    )
      return;
    const images: string[] = [];
    for (const { read, mediaType } of pictures) {
      const bytes = await read().catch(() => undefined);
      if (!bytes) return;
      const saved = await chat.putImage(bytes, mediaType);
      // Without its picture the message says something else: it stays in the field.
      if ("refusal" in saved) return;
      images.push(saved.path);
    }
    if (drafts.get(target, "chat") !== text) return;
    drafts.clear(target, "chat");
    const refusal = await chat.send({ text, images });
    if (refusal && drafts.get(target, "chat") === "") drafts.set(target, "chat", text);
  } catch {
    // An interrupted settings change or send leaves the draft for a manual retry.
    return;
  } finally {
    unwatch();
  }
}
