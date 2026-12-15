import { describe, expect, it } from "vitest";

import type { BotDecisionCardView, QuestionDecisionPayload } from "../contract.ts";
import { answerToRun } from "./bot-task-orchestrator-view.ts";

const question = (payload: Partial<QuestionDecisionPayload>): BotDecisionCardView => ({
  id: "c1",
  botId: "b1",
  kind: "question",
  status: "pending",
  version: 1,
  createdAt: 0,
  updatedAt: 0,
  payload: { title: "#1", prompt: "Where?", options: [], ...payload },
});

// How a settled Bot card answers its Run (decision 0141): the agent's own keys when its adapter named them.
describe("answerToRun", () => {
  it("presses several questions' picks in order, the keys around them included", () => {
    const card = question({
      questions: [
        {
          question: "Where?",
          options: [
            { key: "1", label: "Materials", keys: ["1"] },
            { key: "2", label: "Settings", keys: ["2"] },
          ],
        },
        {
          question: "Which parts?",
          multiple: true,
          options: [
            { key: "1", label: "Rules", keys: ["1"] },
            { key: "2", label: "Memory", keys: ["2"] },
          ],
        },
      ],
      next: ["tab"],
      submit: ["1"],
    });
    // Options go in listed order, whatever order they were ticked in.
    expect(answerToRun(card, { kind: "picks", picks: [["2"], ["2", "1"]] })).toEqual({
      keys: ["2", "1", "2", "tab", "1"],
    });
  });

  it("types a reply after the agent's `Other`, else after declining, else as before", () => {
    const other = question({
      options: [
        { key: "1", label: "Only Safari", keys: ["1"] },
        { key: "2", label: "Other reply…", keys: ["2"], typed: true },
      ],
    });
    expect(answerToRun(other, { kind: "text", text: "Both" })).toEqual({
      keys: ["2"],
      text: "Both",
    });
    const permission = question({
      options: [
        { key: "1", label: "Yes", keys: ["1"] },
        { key: "esc", label: "No", keys: ["esc"] },
      ],
    });
    expect(answerToRun(permission, { kind: "text", text: "Use pnpm" })).toEqual({
      keys: ["esc"],
      text: "Use pnpm",
    });
    expect(answerToRun(question({}), { kind: "text", text: "Go on" })).toEqual({ text: "Go on" });
    const several = question({
      questions: [
        { question: "A?", options: [{ key: "1", label: "a", keys: ["1"] }] },
        { question: "B?", options: [{ key: "1", label: "b", keys: ["1"] }] },
      ],
    });
    expect(answerToRun(several, { kind: "text", text: "Neither" })).toEqual({
      keys: ["esc"],
      text: "Neither",
    });
    expect(
      answerToRun(question({ options: [{ key: "y", label: "Yes" }] }), {
        kind: "option",
        optionKey: "y",
        label: "Yes",
      }),
    ).toEqual({ text: "y" });
  });
});
