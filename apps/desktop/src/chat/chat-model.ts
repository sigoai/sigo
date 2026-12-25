import { type Accessor, cleanup, computed, effect, signal } from "nsh";

import { type ChatAnswers, createChatAnswers } from "./chat-answers.ts";
import { type ChatCompose, createChatCompose } from "./chat-compose.ts";
import { type ChatDetails, createChatDetails } from "./chat-details.ts";
import { type ChatSession, phaseOf, steady } from "./chat-session.ts";
import type { ChatAnswered, ChatPanel, ChatStatus, ChatView, ChatWorking } from "./chat-state.ts";

/** How long the way to a computer may take before Chat says that it still waits. */
const LONG_WAIT_MS = 8000;
/** How long an answer from another device stays on the card (rule A13). */
const ANSWERED_MS = 60_000;

/** What stands in the place of the messages. */
export type ChatPlace = "loading" | "rows" | "start" | "screen" | "sentence" | "nothing";
/** What stands above the message field in the same card: one thing, the most urgent one. */
export type ChatTop =
  | "unsent"
  | "failed"
  | "waiting"
  | "request"
  | "panel"
  | "answered"
  | "side"
  | "none";

/** Everything that one Chat draws from, and the state it keeps itself. */
export interface ChatModel {
  readonly session: ChatSession;
  readonly status: Accessor<ChatStatus | null>;
  readonly agent: Accessor<string>;
  readonly agentName: Accessor<string>;
  readonly working: Accessor<ChatWorking | null>;
  /** The agent's own screen: on the card, or in the place of the messages. */
  readonly panel: Accessor<ChatPanel | null>;
  /** Why there is no conversation to show, in one sentence. */
  readonly sentence: Accessor<string>;
  readonly answered: Accessor<ChatAnswered | null>;
  readonly answers: ChatAnswers;
  readonly compose: ChatCompose;
  readonly details: ChatDetails;
  /** The computer's time, each second while something runs. */
  readonly now: Accessor<number>;
  readonly mayType: Accessor<boolean>;
  readonly place: Accessor<ChatPlace>;
  readonly top: Accessor<ChatTop>;
  /** There is somebody to write to. */
  readonly hasField: Accessor<boolean>;
}

export interface ChatModelOptions {
  readonly session: ChatSession;
  readonly active: Accessor<boolean>;
  readonly computer: Accessor<string>;
  readonly onSent: () => void;
}

export function createChatModel(options: ChatModelOptions): ChatModel {
  const { session, active } = options;
  const connection = computed<ChatView["connection"]>(() => session.view().connection);
  const status = computed(() => session.view().state?.status ?? null);
  const agentName = computed(() => session.view().state?.agentName || "the agent");
  const mayType = computed(() => session.view().state?.mayType ?? false);

  const working = phaseOf(status, "working");
  const asking = phaseOf(status, "asking");
  const onCard = phaseOf(status, "panel");
  const unavailable = phaseOf(status, "unavailable");
  const panel = computed(() => onCard() ?? unavailable()?.panel ?? null);
  const sentence = computed(() => {
    if (connection() === "unsupported") {
      return `Update Sigo on ${options.computer()} to read this conversation.`;
    }
    if (connection() === "ended") return `This device can no longer open ${options.computer()}.`;
    return unavailable()?.text ?? "";
  });

  const answers = createChatAnswers(
    computed(() => asking()?.request ?? null),
    session.answer,
  );
  const live = computed(() => connection() === "live" && mayType());
  const compose = createChatCompose({ session, answers, panel, live, onSent: options.onSent });
  cleanup(() => compose.attachments.dispose());
  const conversation = computed(() => session.view().state?.conversation ?? "");
  const details = createChatDetails(session.readDetail, conversation);

  const side = steady(() => {
    const { tasks = null, background = null } = status() ?? {};
    return { tasks, background };
  });
  const runs = computed(
    () => working() !== null || side().tasks !== null || side().background !== null,
  );
  const second = signal(0);
  effect(() => {
    if (!active() || !runs()) return;
    const timer = setInterval(() => second.update((count) => count + 1), 1000);
    return () => clearInterval(timer);
  });
  const clock = computed(() => session.view().state?.clock ?? 0);

  const waitsLong = signal(false);
  effect(() => {
    if (!active() || connection() !== "waiting") return;
    const timer = setTimeout(() => waitsLong.set(true), LONG_WAIT_MS);
    return () => {
      clearTimeout(timer);
      waitsLong.set(false);
    };
  });

  const lastAnswer = steady(() => status()?.answered ?? null);
  const answerLeft = signal("");
  const answered = computed(() => {
    const last = lastAnswer();
    if (!last || last.requestId === session.view().answeredHere) return null;
    if (last.requestId === answerLeft()) return null;
    return Date.now() + clock() < last.at + ANSWERED_MS ? last : null;
  });
  effect(() => {
    const shown = answered();
    if (!shown) return;
    const left = shown.at + ANSWERED_MS - (Date.now() + clock());
    const timer = setTimeout(() => answerLeft.set(shown.requestId), left);
    return () => clearTimeout(timer);
  });

  const place = computed<ChatPlace>(() => {
    const { state, sent } = session.view();
    if (connection() === "unsupported" || connection() === "ended") return "sentence";
    if (unavailable()?.panel) return "screen";
    if (sent.length > 0 || session.rows().length > 0) return "rows";
    if (!state) return connection() === "failed" ? "nothing" : "loading";
    if (sentence() !== "") return "sentence";
    return working() || state.status.queued.length > 0 ? "rows" : "start";
  });

  const top = computed<ChatTop>(() => {
    if (compose.unsent() !== null) return "unsent";
    if (connection() === "failed") return "failed";
    if (waitsLong()) return "waiting";
    if (answers.request()) return "request";
    if (onCard()) return "panel";
    if (answered()) return "answered";
    return side().tasks || side().background ? "side" : "none";
  });

  const hasField = computed(() => {
    if (connection() === "unsupported" || connection() === "ended") return false;
    if (!session.view().state) return true;
    return mayType() && (unavailable() === null || panel() !== null);
  });

  return {
    session,
    status,
    agent: computed(() => session.view().state?.agent ?? ""),
    agentName,
    working,
    panel,
    sentence,
    answered,
    answers,
    compose,
    details,
    now: computed(() => {
      // Read again each second, and when something starts or the chat comes back.
      second();
      runs();
      active();
      return Date.now() + clock();
    }),
    mayType,
    place,
    top,
    hasField,
  };
}
