import type { BotAsk, LocalTaskCard } from "@sigo/bots/headless";
import * as Haptics from "expo-haptics";
import { act } from "react";
import { createRoot } from "test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { localTask, questionCard } from "../test/bot-chat.tsx";
import { useWaitingResult, type WaitingInChat } from "./use-waiting-result.ts";

vi.mock("react-native", async () => (await import("../test/bot-chat.tsx")).reactNativeMock());
vi.mock("react-native-reanimated", async () =>
  (await import("../test/reanimated.ts")).createReanimatedMock(),
);

type Review = Extract<LocalTaskCard, { kind: "review" }>;
const ASK: BotAsk = { key: "ask", since: 1, from: "bot", card: questionCard("ask") };

function review(
  taskId: string,
  revision: number,
  state: Review["view"]["review"],
  answeredHere = false,
): Review {
  return {
    kind: "review",
    key: `${taskId}:r${revision}`,
    task: localTask(taskId),
    open: state.state === "open",
    answeredHere,
    view: {
      taskTitle: taskId,
      revision,
      waiting: "1m",
      agentSummary: "",
      checklist: [],
      changes: { kind: "no_repository" },
      pictures: [],
      review: state,
    },
  };
}
const open = { state: "open", delivery: { state: "idle" } } as const;
const accepted = { state: "accepted", when: "now" } as const;

function mount() {
  let now: WaitingInChat | undefined;
  const root = createRoot();
  function Probe({ of }: { readonly of: Parameters<typeof useWaitingResult> }) {
    now = useWaitingResult(...of);
    return null;
  }
  const show = (
    cards: readonly LocalTaskCard[],
    asks: readonly BotAsk[] = [],
    taskId?: string,
    asked = false,
  ): void =>
    act(() => root.render(<Probe of={[cards, asks, { taskId, linked: undefined, asked }]} />));
  return {
    show,
    get state() {
      if (!now) throw new Error("Hook did not mount");
      return now;
    },
  };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

it("keeps what was accepted here for a moment, taps once, and then goes on to the next", () => {
  const next = review("b", 1, open);
  const chat = mount();
  chat.show([review("a", 1, open), next]);
  expect(chat.state.result?.key).toBe("a:r1");

  const done = review("a", 1, accepted, true);
  chat.show([done, next]);
  expect(chat.state.result?.key).toBe("a:r1");
  expect(chat.state.settled).toEqual([]);
  expect(Haptics.impactAsync).toHaveBeenCalledOnce();

  act(() => vi.advanceTimersByTime(1_000));
  expect(chat.state.result?.key).toBe("b:r1");
  expect(chat.state.settled.map(({ key }) => key)).toEqual(["a:r1"]);
  expect(Haptics.impactAsync).toHaveBeenCalledOnce();
});

it("does not hold what was accepted on another device", () => {
  const chat = mount();
  chat.show([review("a", 1, open)]);
  chat.show([review("a", 1, accepted)]);
  expect(chat.state.result).toBeUndefined();
  expect(Haptics.impactAsync).not.toHaveBeenCalled();
});

it("leaves a replaced result under the finger until the newer one is asked for", () => {
  const replaced = { state: "superseded", by: 2, onScreen: true, when: "now" } as const;
  const newer = review("a", 2, open);
  const chat = mount();
  chat.show([review("a", 1, open)]);
  chat.show([review("a", 1, replaced), newer]);
  expect(chat.state.result?.key).toBe("a:r1");
  act(() => chat.state.showNewer?.());
  expect(chat.state.result?.key).toBe("a:r2");
  // In the text it is a line from then on.
  expect(chat.state.settled).toMatchObject([{ view: { review: { onScreen: false } } }]);
});

it("lets a question go first, unless the person went to the result", () => {
  const chat = mount();
  chat.show([review("a", 1, open)], [ASK]);
  expect([chat.state.result, chat.state.asks]).toEqual([undefined, [ASK]]);
  // Whether old messages are still wanted is such a question too.
  chat.show([review("a", 1, open)], [], undefined, true);
  expect(chat.state.result).toBeUndefined();
  chat.show([review("a", 1, open)], [ASK], "a");
  expect([chat.state.result?.key, chat.state.asks]).toEqual(["a:r1", []]);
});
