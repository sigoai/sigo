import { type Accessor, cleanup, computed, effect, signal, untracked } from "nsh";
import type { InboxDeviceApproval, SidebarInboxSliceVm, SidebarSpacesSliceVm } from "sigo-native";

import { ASK_FOR_ANOTHER_REQUEST } from "../inbox/index.ts";
import { buildHomeStack, type HomeAnswer, type HomeCard } from "./home-stack.ts";

/**
 * What became of an answer. A `problem` says why it did not arrive, and its card comes back. When
 * it is `over`, the question takes no answer any more.
 */
export type HomeSendResult =
  | { readonly status: "sent" }
  | { readonly status: "over" | "problem"; readonly text: string };

export type HomeNotice =
  | { readonly kind: "held"; readonly name: string; readonly answer: string }
  | { readonly kind: "told"; readonly name: string; readonly text: string };

export const ANSWERED_ELSEWHERE = "Already answered on another device";
export const REQUEST_EXPIRED = `Expired. ${ASK_FOR_ANOTHER_REQUEST}`;

export interface HomeStoreInput {
  readonly inbox?: Accessor<SidebarInboxSliceVm> | undefined;
  readonly spaces?: Accessor<SidebarSpacesSliceVm> | undefined;
  readonly devices: Accessor<readonly InboxDeviceApproval[]>;
  readonly send: (card: HomeCard, answer: HomeAnswer) => Promise<HomeSendResult>;
}

/** An answer given on Home can be taken back for this long (decision 0173). */
export const ANSWER_HOLD_MS = 5_000;
/** A question that is still open this long after its answer was sent did not take it. */
const ANSWER_SETTLE_MS = 10_000;

export interface HomeStore {
  /** The stack: the first card is in front. */
  readonly cards: Accessor<readonly HomeCard[]>;
  readonly notice: Accessor<HomeNotice | null>;
  readonly problemOf: (card: HomeCard) => string;
  /** The Inbox as it is once the answers given here have arrived. */
  readonly inbox: Accessor<SidebarInboxSliceVm | undefined>;
  readonly deviceCount: Accessor<number>;
  readonly answer: (card: HomeCard, answer: HomeAnswer) => void;
  readonly undo: () => void;
  /** Sends the held answer now. It is never lost. */
  readonly flush: () => Promise<void>;
  readonly later: (card: HomeCard) => void;
}

function without<T>(set: ReadonlySet<T>, value: T): ReadonlySet<T> {
  return new Set([...set].filter((other) => other !== value));
}

/**
 * What waits for the person, and the one answer that Home holds back for five seconds. Lives as
 * long as the window, so that leaving Home neither loses an answer nor asks twice.
 */
export function createHomeStore(input: HomeStoreInput): HomeStore {
  /** Questions answered here. Their cards are gone although the agent may still say it waits. */
  const answered = signal<ReadonlySet<string>>(new Set());
  const postponed = signal<readonly string[]>([]);
  const returned = signal("");
  const problems = signal<ReadonlyMap<string, string>>(new Map());
  const notice = signal<HomeNotice | null>(null);
  let held: { readonly card: HomeCard; readonly answer: HomeAnswer } | null = null;
  let holdTimer: ReturnType<typeof setTimeout> | undefined;
  let noticeTimer: ReturnType<typeof setTimeout> | undefined;
  const settleTimers = new Set<ReturnType<typeof setTimeout>>();

  const waiting = computed(() => {
    const spaces = input.spaces?.();
    return buildHomeStack({
      inbox: input.inbox?.(),
      devices: input.devices(),
      selfEnvironmentId: spaces?.computers.find((computer) => computer.isSelf)?.environmentId ?? "",
    });
  });

  const cards = computed(() => {
    const order = postponed();
    const place = (card: HomeCard) => (card.key === returned() ? -1 : order.indexOf(card.key) + 1);
    return waiting()
      .filter((card) => !answered().has(card.key))
      .toSorted((one, other) => place(one) - place(other));
  });

  const inbox = computed(() => {
    const slice = input.inbox?.();
    const gone = answered();
    if (!slice || gone.size === 0) return slice;
    const done = waiting().filter((card) => gone.has(card.key));
    const entries = new Set(
      done.flatMap(({ source }) => (source.kind === "agent" ? [source.entry] : [])),
    );
    const approvals = new Set(
      done.flatMap(({ source }) => (source.kind === "operation" ? [source.approval] : [])),
    );
    // The projection counts neither devices nor results.
    const counted = done.filter((card) => card.kind === "ask" && card.source.kind !== "device");
    return {
      ...slice,
      needsYouCount: slice.needsYouCount - counted.length,
      entries: slice.entries.map((entry) =>
        entries.has(entry) ? { ...entry, state: "In progress" } : entry,
      ),
      approvals: slice.approvals.filter((approval) => !approvals.has(approval)),
    };
  });

  const deviceCount = computed(
    () =>
      waiting().filter((card) => card.source.kind === "device" && !answered().has(card.key)).length,
  );

  const stillWaits = (key: string) => untracked(() => waiting().some((card) => card.key === key));

  const bringBack = (key: string, problem: string) => {
    answered.set(without(answered(), key));
    problems.set(new Map([...problems(), [key, problem]]));
    returned.set(key);
  };

  const tell = (card: HomeCard, text: string) => {
    clearTimeout(noticeTimer);
    notice.set({ kind: "told", name: card.name, text });
    noticeTimer = setTimeout(() => notice.set(null), ANSWER_HOLD_MS);
  };

  /** Why a question went away before its answer left. */
  const whyGone = ({ source }: HomeCard): string => {
    if (source.kind !== "operation") return ANSWERED_ELSEWHERE;
    const { id, environmentId } = source.approval;
    const now = input
      .inbox?.()
      .approvals.find((one) => one.id === id && one.environmentId === environmentId);
    return now?.decidedBy ? ANSWERED_ELSEWHERE : REQUEST_EXPIRED;
  };

  const deliver = async (card: HomeCard, answer: HomeAnswer) => {
    const result = await input.send(card, answer);
    if (result.status === "over") tell(card, result.text);
    if (result.status === "problem") {
      if (stillWaits(card.key)) bringBack(card.key, result.text);
      else tell(card, result.text);
    }
    if (result.status !== "sent" || card.source.kind === "device") return;
    const timer = setTimeout(() => {
      settleTimers.delete(timer);
      if (stillWaits(card.key)) bringBack(card.key, "Still waiting. Open it to see why.");
    }, ANSWER_SETTLE_MS);
    settleTimers.add(timer);
  };

  const release = () => {
    clearTimeout(holdTimer);
    const current = held;
    held = null;
    if (current) notice.set(null);
    return current;
  };

  const flush = async () => {
    const current = release();
    if (current) await deliver(current.card, current.answer);
  };

  // Answered on another device in the meantime: the held answer is dropped (decision 0092).
  effect(() => {
    const open = new Set(waiting().map((card) => card.key));
    untracked(() => {
      if (!held || open.has(held.card.key)) return;
      const dropped = release();
      if (dropped) tell(dropped.card, whyGone(dropped.card));
    });
  });

  cleanup(() => {
    void flush();
    clearTimeout(noticeTimer);
    for (const timer of settleTimers) clearTimeout(timer);
  });

  return {
    cards,
    notice,
    problemOf: (card) => problems().get(card.key) ?? "",
    inbox,
    deviceCount,
    answer: (card, answer) => {
      void flush();
      clearTimeout(noticeTimer);
      held = { card, answer };
      returned.set("");
      problems.set(new Map([...problems()].filter(([key]) => key !== card.key)));
      answered.set(new Set([...answered(), card.key]));
      notice.set({ kind: "held", name: card.name, answer: answer.label });
      holdTimer = setTimeout(() => void flush(), ANSWER_HOLD_MS);
    },
    undo: () => {
      const current = release();
      if (!current) return;
      answered.set(without(answered(), current.card.key));
      returned.set(current.card.key);
    },
    flush,
    later: (card) => {
      if (returned() === card.key) returned.set("");
      postponed.set([...postponed().filter((key) => key !== card.key), card.key]);
    },
  };
}
