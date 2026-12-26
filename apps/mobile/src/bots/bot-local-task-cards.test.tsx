import { attemptWaits, type AgentRequest, type LocalTask } from "@sigo/bots/contract";
import { delegatedAnswers, localTaskDecisions } from "@sigo/bots/headless";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "test-renderer";
import { describe, expect, it, vi } from "vitest";

import { BotLocalTaskCards } from "./bot-local-task-cards.tsx";
import { localTasksOf } from "./testing.ts";

vi.mock("react-native", () => ({ Text: "Text", View: "View" }));
vi.mock("../ui/index.ts", async () => {
  const { createElement } = await import("react");
  return {
    Button: (props: Record<string, unknown>) => createElement("Button", props),
    Input: (props: Record<string, unknown>) => createElement("Input", props),
  };
});

const review: LocalTask = {
  id: "t1",
  botId: "iris",
  title: "Fix the login page",
  description: "",
  checklist: [],
  requirementsVersion: 1,
  state: "needs_you",
  attempts: [{ id: "a1", state: "delivered", requirementsVersion: 1, createdAt: 1 }],
  revisions: [{ number: 1, attemptId: "a1", review: "open", summary: "Fixed **it**" }],
  openDecisions: [{ kind: "review", revision: 1 }],
  agentRequests: [],
};
const question: AgentRequest = {
  id: "q1",
  attemptId: "a1",
  kind: "question",
  state: "waits_for_owner",
  about: "",
  command: "",
  files: [],
  questions: [
    {
      text: "Which color?",
      several: false,
      options: [
        { label: "Red", description: "" },
        { label: "Blue", description: "Calm" },
      ],
      ownWords: true,
    },
  ],
  canApprove: false,
  answeredByBot: false,
  answer: "",
  correction: "",
  correctionWaiting: false,
};
const asking: LocalTask = {
  ...review,
  id: "t3",
  attempts: [{ id: "a1", state: "running", requirementsVersion: 1, createdAt: 1 }],
  revisions: [],
  openDecisions: [{ kind: "question", requestId: "q1" }],
  agentRequests: [question],
};
const failure: LocalTask = {
  ...review,
  id: "t2",
  attempts: [
    {
      id: "a2",
      state: "lost",
      endingNote: "Could not start codex",
      requirementsVersion: 1,
      createdAt: 1,
    },
  ],
  revisions: [],
  openDecisions: [{ kind: "failure", attemptId: "a2" }],
};

function renderCards(task: LocalTask) {
  const [decision] = localTaskDecisions([task]);
  const [answer] = delegatedAnswers([task]);
  const tasks = localTasksOf(
    decision ? [decision] : [],
    answer ? [answer] : [],
    attemptWaits([task], 0),
  );
  const onNotice = vi.fn();
  const root = createRoot();
  act(() =>
    root.render(
      <QueryClientProvider client={createTestQueryClient()}>
        <BotLocalTaskCards botName="Iris" tasks={tasks} onNotice={onNotice} />
      </QueryClientProvider>,
    ),
  );
  const find = (id: string) => {
    const node = root.container.queryAll(({ props }) => props.testID === id)[0];
    if (!node) throw new Error(`Missing testID=${id}`);
    return node;
  };
  const readTexts = () =>
    root.container.queryAll(({ type }) => type === "Text").map(({ props }) => props.children);
  const texts = readTexts();
  return {
    readTexts,
    decision,
    answer,
    decide: vi.mocked(tasks.decide.mutate),
    onNotice,
    find,
    texts,
  };
}

describe("BotLocalTaskCards", () => {
  it("shows a result as plain text and accepts the shown revision", () => {
    const { decision, decide, onNotice, find, texts } = renderCards(review);
    expect(texts).toEqual([
      "Result r1",
      "Fix the login page",
      "What the agent said",
      "Fixed **it**",
    ]);
    act(() => find("bot-local-task-t1:r1-accept").props.onPress());
    expect(decide.mock.calls[0]?.[0]).toEqual({ action: "accept", decision });

    const [, options] = decide.mock.calls[0] ?? [];
    options?.onError?.(new Error("changed"), { decision } as never, undefined, {} as never);
    expect(onNotice).toHaveBeenLastCalledWith(
      "Could not accept the result. Check it and try again.",
    );
  });

  it("shows the changes and findings of a result and asks for changes", async () => {
    const [attempt] = review.attempts;
    const { decision, decide, find, texts, readTexts } = renderCards({
      ...review,
      attempts: [
        {
          ...attempt!,
          evidence: {
            changes: {
              kind: "captured",
              files: [{ path: "login.ts", kind: "modified", lines: { added: 1, removed: 0 } }],
              totalFiles: 1,
              addedLines: 1,
              removedLines: 0,
              leftOut: [],
            },
            checks: [
              { item: "Safari works", finding: "met", basis: { kind: "file", path: "login.ts" } },
            ],
          },
        },
      ],
    });
    expect(texts).toContain("Met: Safari works\nChanged file: login.ts");
    expect(texts).toContain("1 file changed, +1 -0");
    act(() => find("bot-changed-file-login.ts").props.onPress());
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(readTexts()).toContain("+changed login.ts");

    const request = () => find("bot-local-task-t1:r1-request-changes").props;
    expect(request().disabled).toBe(true);
    act(() => find("bot-local-task-t1:r1-feedback").props.onChangeText(" Add a test. "));
    act(() => request().onPress());
    expect(decide.mock.calls[0]?.[0]).toEqual({
      action: "request_changes",
      decision,
      feedback: "Add a test.",
    });
  });

  it("says when the agent of a Task waits for a place or for its limit", () => {
    const waiting = (state: "queued" | "waiting_for_limit"): LocalTask => ({
      ...review,
      attempts: [{ id: "a1", state, requirementsVersion: 1, createdAt: 1 }],
      revisions: [],
      openDecisions: [],
    });
    expect(renderCards(waiting("queued")).texts).toEqual([
      "Fix the login page",
      "Queued \u00b7 Starts when another agent is finished",
    ]);
    expect(renderCards(waiting("waiting_for_limit")).texts).toContain(
      "Waiting for agent limit \u00b7 Goes on when the limit resets",
    );
  });

  it("says when there is no repository", () => {
    const [attempt] = review.attempts;
    const evidence = { changes: { kind: "no_repository" }, checks: [] } as const;
    const { texts } = renderCards({ ...review, attempts: [{ ...attempt!, evidence }] });
    expect(texts).toContain("No repository: changes not captured");
  });

  it("shows why work did not finish and sends the owner's answer", () => {
    const { decision, decide, find, texts } = renderCards(failure);
    expect(texts).toEqual(["Not finished", "Fix the login page", "Could not start codex"]);
    const send = () => find("bot-local-task-t2:a2-send").props;
    expect(send().disabled).toBe(true);
    act(() => find("bot-local-task-t2:a2-answer").props.onChangeText(" Use Claude Code. "));
    act(() => send().onPress());
    expect(decide.mock.calls[0]?.[0]).toEqual({
      action: "tell_bot",
      decision,
      text: "Use Claude Code.",
    });
  });

  it("answers a question with one option", () => {
    const { decision, decide, find } = renderCards(asking);
    const send = () => find("bot-local-task-t3:q1-send").props;
    expect(send().disabled).toBe(true);
    act(() => find("bot-local-task-t3:q1-0-0").props.onPress());
    act(() => find("bot-local-task-t3:q1-0-1").props.onPress());
    act(() => send().onPress());
    expect(decide.mock.calls[0]?.[0]).toEqual({
      action: "answer",
      decision,
      answers: [{ options: [1], text: "" }],
    });
  });

  it("allows once or declines what a Guardrail stopped", () => {
    const stopped: AgentRequest = {
      ...question,
      kind: "permission",
      command: "git push origin main",
      guardrail: "Merge to main",
      canApprove: true,
    };
    const { decision, decide, find, texts } = renderCards({
      ...asking,
      openDecisions: [{ kind: "guardrail", requestId: "q1" }],
      agentRequests: [stopped],
    });
    expect(texts).toContain("git push origin main");
    act(() => find("bot-local-task-t3:q1-decline").props.onPress());
    expect(decide.mock.calls[0]?.[0]).toEqual({ action: "decline", decision });
  });

  it("lists an answer of the Bot and corrects it", () => {
    const { answer, decide, find, texts } = renderCards({
      ...asking,
      state: "working",
      openDecisions: [],
      agentRequests: [{ ...question, state: "answered", answeredByBot: true, answer: "Red" }],
    });
    expect(texts).toEqual(["Fix the login page", "Which color?", "Iris: Red"]);
    act(() => find("bot-answered-t3:q1-correct").props.onPress());
    act(() => find("bot-answered-t3:q1-text").props.onChangeText(" Use blue. "));
    act(() => find("bot-answered-t3:q1-send").props.onPress());
    expect(decide.mock.calls[0]?.[0]).toEqual({
      action: "correct",
      decision: answer,
      text: "Use blue.",
    });
  });
});
