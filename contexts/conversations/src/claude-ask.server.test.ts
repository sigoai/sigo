import { describe, expect, it } from "vitest";

import { parseClaudeLine } from "./server/claude-transcript.ts";

describe("parseClaudeLine question tool (decision 0119 §6)", () => {
  const asked = (questions: unknown) =>
    JSON.stringify({
      type: "assistant",
      uuid: "a1",
      message: {
        role: "assistant",
        content: [
          { type: "tool_use", id: "toolu_q", name: "AskUserQuestion", input: { questions } },
        ],
      },
    });
  const call = (line: string) => {
    const parsed = parseClaudeLine(line);
    return parsed.kind === "entries" ? parsed.entries[0] : undefined;
  };

  it("keeps the header, the question and each option's label and description for the request card", () => {
    const entry = call(
      asked([
        {
          question: "How should edits show?",
          header: "Diff preview",
          multiSelect: false,
          options: [
            { label: "Short diff (Recommended)", description: "First lines of each edit." },
            { label: "Folded", description: "One line per turn." },
          ],
        },
      ]),
    );
    expect(entry).toMatchObject({
      kind: "tool_call",
      name: "AskUserQuestion",
      ask: {
        header: "Diff preview",
        question: "How should edits show?",
        options: [
          { label: "Short diff (Recommended)", description: "First lines of each edit." },
          { label: "Folded", description: "One line per turn." },
        ],
      },
    });
    expect(entry?.kind === "tool_call" && entry.ask?.several).toBeUndefined();
  });

  it("answers several questions in turn and submits on the review with `1` (decision 0141, Claude Code 2.1.347)", () => {
    const one = { question: "Which?", header: "Pick", options: [{ label: "A" }, { label: "B" }] };
    const many = {
      question: "Tools?",
      options: [{ label: "T1" }, { label: "T2" }],
      multiSelect: true,
    };
    expect(call(asked([one, many]))).toMatchObject({
      ask: {
        header: "Pick",
        question: "Which?",
        several: true,
        questions: [
          { header: "Pick", question: "Which?", options: [{ label: "A" }, { label: "B" }] },
          { question: "Tools?", options: [{ label: "T1" }, { label: "T2" }], multiple: true },
        ],
        // A digit moves past a single choice; Tab leaves a multiple choice; `1` is the review's Submit.
        next: ["tab"],
        submit: ["1"],
      },
    });
  });

  it("submits a multiple choice asked alone on its Submit row, which Tab reaches", () => {
    const many = {
      question: "Tools?",
      options: [{ label: "T1" }, { label: "T2" }],
      multiSelect: true,
    };
    const entry = call(asked([many]));
    expect(entry).toMatchObject({
      ask: { question: "Tools?", several: true, next: ["tab"], submit: ["enter"] },
    });
    expect(entry?.kind === "tool_call" && entry.ask).not.toHaveProperty("multiple");
  });

  it("leaves a malformed input as a plain call", () => {
    expect(call(asked("not a list"))).not.toHaveProperty("ask");
  });
});
