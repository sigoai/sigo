import {
  SENT_ROWS,
  withTextBack,
  type ChatSnapshot,
  type ChatTerminal,
} from "@sigo/conversations/client";
import {
  ChatRefusalCode,
  ChatRefusalSchema,
  createProto,
  type ChatRefusal,
} from "@sigo/daemon-protocol";

import { chatPictureTray } from "../chat-picture-trays.ts";
import type { PickedPicture } from "../picture-sources.ts";
import type { TerminalDraftStore, TerminalDraftTarget } from "../terminal-drafts.ts";
import { matchChatChoice, type ComposeChoice } from "./compose-models.ts";

/** An agent that asks something first, such as whether it may trust the folder, takes this many seconds at most. */
const READY_SECONDS = 120;

export interface InitialChatSettings {
  readonly model?: ComposeChoice | undefined;
  readonly effort?: ComposeChoice | undefined;
}

/** Permission to type also covers startup questions and sign-in screens. */
function readyForMessage({ connection, state }: ChatSnapshot): boolean {
  if (connection !== "live" || !state?.mayType) return false;
  const { phase } = state.status;
  return phase.case === "notStarted" || (phase.case === "idle" && !phase.value.unsentText);
}

/** Resolves once the agent takes messages; false when it did not in time, or when this device lost access. */
function takesMessages(chat: Pick<ChatTerminal, "store">, signal?: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    let left = READY_SECONDS;
    const done = (ready: boolean) => {
      clearInterval(clock);
      signal?.removeEventListener("abort", cancel);
      unsubscribe();
      resolve(ready);
    };
    const look = () => {
      const snapshot = chat.store.getState();
      if (snapshot.connection === "ended") done(false);
      else if (readyForMessage(snapshot)) done(true);
    };
    const cancel = () => done(false);
    // Counted second by second while the computer answers: a locked phone and a lost connection use up no time.
    const clock = setInterval(() => {
      if (chat.store.getState().connection === "live") left -= 1;
      if (left <= 0) cancel();
    }, 1000);
    const unsubscribe = chat.store.subscribe(look);
    signal?.addEventListener("abort", cancel, { once: true });
    if (signal?.aborted) cancel();
    else look();
  });
}

async function applyInitialSettings(
  chat: Partial<Pick<ChatTerminal, "readChoices" | "set">>,
  settings: InitialChatSettings | undefined,
  signal?: AbortSignal,
): Promise<void> {
  if (!settings || !chat.readChoices || !chat.set) return;
  const entries: readonly (readonly ["model" | "effort", ComposeChoice | undefined])[] = [
    ["model", settings.model],
    ["effort", settings.effort],
  ];
  for (const [id, wanted] of entries) {
    if (signal?.aborted) return;
    if (!wanted) continue;
    const { choices } = await chat.readChoices(id);
    if (signal?.aborted) return;
    const matched = matchChatChoice(choices, wanted);
    if (matched && !matched.current) await chat.set(id, matched.id);
  }
}

/** The paths of the pictures on the computer, or why one is not there. */
async function savePictures(
  chat: Pick<ChatTerminal, "store" | "putImage">,
  pictures: readonly PickedPicture[],
  signal?: AbortSignal,
): Promise<readonly string[] | string> {
  const paths: string[] = [];
  for (const { read, mediaType } of pictures) {
    let bytes;
    try {
      bytes = await read();
    } catch {
      return "Not sent. The picture could not be read.";
    }
    let saved = await chat.putImage(bytes, mediaType);
    // A phone that was locked meanwhile lost the connection. Saving a picture twice does no harm.
    if (
      "refusal" in saved &&
      saved.refusal.code === ChatRefusalCode.NOT_CONFIRMED &&
      (await takesMessages(chat, signal))
    )
      saved = await chat.putImage(bytes, mediaType);
    if ("refusal" in saved) return saved.refusal.text;
    paths.push(saved.path);
  }
  return paths;
}

/**
 * Sends what was written for a new agent as soon as it listens. Until then the words stand in its message field, so
 * they are not lost when it never does, and whoever changes or sends them there is not answered twice. A message that
 * does not go leaves its pictures there too, and `say` is told why.
 */
export async function sendFirstMessage({
  chat,
  agentName,
  drafts,
  target,
  text,
  pictures,
  settings,
  signal,
  say,
}: {
  readonly chat: Pick<ChatTerminal, "store" | "watch" | "send" | "putImage" | "setNotSent"> &
    Partial<Pick<ChatTerminal, "readChoices" | "set">>;
  readonly agentName: string;
  readonly drafts: Pick<TerminalDraftStore, "get" | "startChat" | "set" | "clear">;
  readonly target: TerminalDraftTarget;
  readonly text: string;
  readonly pictures: readonly PickedPicture[];
  readonly settings?: InitialChatSettings | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly say: (reason: string) => void;
}): Promise<void> {
  if (signal?.aborted) return;
  drafts.startChat(target, text);
  // A lost reply can still be confirmed by the message's row before Chat opens.
  const unwatch = chat.watch(SENT_ROWS);
  const stillPending = () => drafts.get(target, "chat") === text;
  const notReady = `Not sent. ${agentName} was not ready for it.`;

  /** Undefined once it went, else why it did not. */
  async function attempt(): Promise<ChatRefusal | string | undefined> {
    if (!(await takesMessages(chat, signal)) || !stillPending()) return notReady;
    await applyInitialSettings(chat, settings, signal);
    if (!(await takesMessages(chat, signal))) return notReady;
    const images = await savePictures(chat, pictures, signal);
    // Without its picture the message says something else: it stays in the field.
    if (typeof images === "string") return images;
    if (signal?.aborted || !stillPending() || !readyForMessage(chat.store.getState()))
      return notReady;
    return chat.send({ text, images });
  }

  let problem: ChatRefusal | string | undefined;
  try {
    problem = await attempt();
  } catch {
    problem = notReady;
  } finally {
    unwatch();
  }
  // What was written for a computer that this device lost access to is gone with it.
  if (signal?.aborted || chat.store.getState().connection === "ended") return;
  const current = drafts.get(target, "chat");
  if (problem === undefined) {
    if (current === text) drafts.clear(target, "chat");
    return;
  }
  chatPictureTray(chat).add(pictures);
  if (typeof problem !== "string") {
    if (current !== text) drafts.set(target, "chat", withTextBack(current, text));
    say(problem.text);
  } else if (current === text) {
    chat.setNotSent(
      createProto(ChatRefusalSchema, { code: ChatRefusalCode.NOT_SENT, text: problem }),
    );
    say(problem);
  }
}
