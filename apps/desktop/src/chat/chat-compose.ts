import { type Accessor, computed, signal, type Signal } from "nsh";

import type { ChatAnswers } from "./chat-answers.ts";
import { type ChatAttachments, createChatAttachments } from "./chat-attachments.ts";
import type { ChatSession } from "./chat-session.ts";
import { type ChatPanel, REFUSED_FOR_DRAFT } from "./chat-state.ts";

export interface ChatComposeOptions {
  readonly session: ChatSession;
  readonly answers: ChatAnswers;
  readonly panel: Accessor<ChatPanel | null>;
  /** The computer is there, and this device may write to the terminal. */
  readonly live: Accessor<boolean>;
  /** A message goes out: the conversation follows it. */
  readonly onSent: () => void;
}

/** What the message field holds, and what Send does with it. */
export interface ChatCompose {
  /** Where the words go: to the agent, to its question, or into its own screen. */
  readonly target: Accessor<"message" | "answer" | "panel">;
  readonly value: Accessor<string>;
  readonly setValue: (value: string) => void;
  readonly attachments: ChatAttachments;
  readonly uploading: Accessor<number>;
  /** Send was pressed, and the message goes out once its images are there. */
  readonly held: Accessor<boolean>;
  readonly canSend: Accessor<boolean>;
  readonly submit: () => void;
  /** Sends these words and leaves the field alone. */
  readonly say: (words: string) => void;
  readonly stopping: Accessor<boolean>;
  readonly stop: () => void;
  readonly press: (key: string) => void;
  /** Why the last thing did not go in. */
  readonly problem: Signal<string>;
  /** Text in the terminal that nobody sent, which holds this message up. */
  readonly unsent: Accessor<string | null>;
  readonly sendInstead: () => void;
  readonly editUnsent: () => void;
}

export function createChatCompose(options: ChatComposeOptions): ChatCompose {
  const { session, answers, panel, live } = options;
  const draft = signal("");
  // What is typed for one screen of the agent stays out of the message.
  const typed = signal({ panelId: "", text: "" });
  const problem = signal("");
  const unsent = signal<string | null>(null);
  /** The exact message submitted while its images upload. */
  const held = signal<{ words: string; imageIds: string[]; replaceDraft: boolean } | null>(null);
  const stopping = signal(false);
  /** The person took the terminal's own text into the field, so the message takes its place. */
  let edits = false;

  const attachments = createChatAttachments({
    put: session.putImage,
    onSettled: () => {
      const pending = held();
      if (!pending || uploading() > 0) return;
      held.set(null);
      const images = attachments.items();
      if (
        live() &&
        target() === "message" &&
        draft().startsWith(pending.words) &&
        images.length === pending.imageIds.length &&
        images.every((image, index) => image.id === pending.imageIds[index])
      ) {
        sendDraft(pending.replaceDraft, pending.words);
      }
    },
    onFailed: (why) => {
      problem.set(held() === null ? why : `Not sent. ${why}`);
      held.set(null);
    },
  });
  const uploading = computed(() => attachments.items().filter(({ path }) => path === null).length);
  const target = computed(() => {
    if (panel()) return "panel";
    return answers.question()?.ownWords || answers.ticked().length > 0 ? "answer" : "message";
  });
  const value = computed(() => {
    const shown = panel();
    if (!shown) return draft();
    return typed().panelId === shown.id ? typed().text : "";
  });
  const canSend = computed(() => {
    if (!live() || held() !== null) return false;
    if (target() === "panel") return value() !== "";
    if (value().trim() !== "") return true;
    return target() === "answer" ? answers.ticked().length > 0 : attachments.items().length > 0;
  });

  const setValue = (text: string) => {
    problem.set("");
    const shown = panel();
    if (shown) typed.set({ panelId: shown.id, text });
    else {
      const pending = held();
      if (pending && !text.startsWith(pending.words)) held.set(null);
      draft.set(text);
    }
  };

  /** What did not go in comes back, ahead of anything typed since. */
  const giveBack = (text: string) =>
    draft.update((since) => [text, since].filter((part) => part !== "").join("\n"));

  const send = async (
    text: string,
    images: ReturnType<ChatAttachments["take"]>,
    replaceDraft: boolean,
  ) => {
    problem.set("");
    unsent.set(null);
    options.onSent();
    const paths = images.flatMap(({ path }) => path ?? []);
    const refusal = await session.send(text, paths, replaceDraft);
    if (refusal === null) return;
    giveBack(text);
    attachments.restore(images);
    if (refusal.code === REFUSED_FOR_DRAFT) unsent.set(refusal.draft);
    else problem.set(refusal.text);
  };
  const sendDraft = (replaceDraft: boolean, words = draft()) => {
    // What was typed after Send stays for the next message.
    const since = draft().slice(words.length);
    const text = words.trim();
    if (text === "" && attachments.items().length === 0) return;
    edits = false;
    draft.set(since.trimStart());
    void send(text, attachments.take(), replaceDraft);
  };

  const typeInto = async ({ id, secret }: ChatPanel) => {
    const text = value();
    typed.set({ panelId: id, text: "" });
    const refusal = await session.pressText(id, text);
    if (refusal === null) return;
    problem.set(refusal.text);
    // A secret is never kept, so it is typed again.
    if (!secret)
      typed.update((now) => (now.panelId === id && now.text === "" ? { ...now, text } : now));
  };
  const answerQuestion = async () => {
    const words = answers.question()?.ownWords ? draft().trim() : "";
    if (words !== "") draft.set("");
    // Why it did not go in is on the card.
    if (!(await answers.submit(words)) && words !== "") giveBack(words);
  };

  const submit = () => {
    if (!canSend()) return;
    const shown = panel();
    if (shown) void typeInto(shown);
    else if (target() === "answer") void answerQuestion();
    else if (uploading() > 0) {
      held.set({
        words: draft(),
        imageIds: attachments.items().map(({ id }) => id),
        replaceDraft: edits,
      });
    } else sendDraft(edits);
  };

  return {
    target,
    value,
    setValue,
    attachments,
    uploading,
    held: () => held() !== null,
    canSend,
    submit,
    say: (words) => void send(words, [], false),
    stopping,
    stop: () => {
      if (stopping()) return;
      stopping.set(true);
      problem.set("");
      void session.stop().then((refusal) => {
        stopping.set(false);
        if (refusal) problem.set(refusal.text);
      });
    },
    press: (key) => {
      const shown = panel();
      if (!shown) return;
      problem.set("");
      void session.pressKey(shown.id, key).then((refusal) => {
        if (refusal) problem.set(refusal.text);
      });
    },
    problem,
    unsent,
    sendInstead: () => sendDraft(true),
    editUnsent: () => {
      giveBack(unsent() ?? "");
      unsent.set(null);
      edits = true;
    },
  };
}
