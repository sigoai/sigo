import type { CoreSessions } from "@sigo/environment/server";
import { describe, expect, it } from "vitest";

import { pressRunKeys, runAsked } from "../src/bot-run-asked.ts";

// A Bot Run's prompt in the Bot card's shape, from what Chat makes of its agent's conversation (decision 0141).
describe("runAsked", () => {
  it("keeps a permission request's own options and the keys that pick them", () => {
    expect(
      runAsked({
        question: "Run this command?",
        options: [
          { key: "1", text: "Yes" },
          { key: "esc", text: "No" },
        ],
      }),
    ).toEqual({
      question: "Run this command?",
      asked: {
        options: [
          { key: "1", label: "Yes", keys: ["1"] },
          { key: "esc", label: "No", keys: ["esc"] },
        ],
      },
    });
  });

  it("keeps several questions, the keys around them, and `Other` as a typed reply", () => {
    expect(
      runAsked({
        question: "Where?",
        header: "Place",
        questions: [
          {
            question: "Where?",
            options: [
              { key: "1", text: "Materials", description: "Next to rules" },
              { key: "2", text: "Other reply…", opensTerminal: true },
            ],
          },
          { question: "Which?", multiple: true, options: [{ key: "1", text: "Rules" }] },
        ],
        next: ["tab"],
        submit: ["1"],
      }),
    ).toEqual({
      question: "Where?",
      asked: {
        header: "Place",
        options: [],
        questions: [
          {
            question: "Where?",
            options: [
              { key: "1", label: "Materials", description: "Next to rules", keys: ["1"] },
              { key: "2", label: "Other reply…", keys: ["2"], typed: true },
            ],
          },
          {
            question: "Which?",
            multiple: true,
            options: [{ key: "1", label: "Rules", keys: ["1"] }],
          },
        ],
        next: ["tab"],
        submit: ["1"],
      },
    });
  });

  it("offers nothing it cannot press: options only in the terminal, none, or a key a Run cannot send", () => {
    expect(runAsked({ question: "Which?", inTerminal: true })).toBeUndefined();
    expect(runAsked({ question: "Action Required" })).toBeUndefined();
    expect(
      runAsked({
        question: "Answer",
        options: [{ key: "1", keys: ["shift+left", "1"], text: "A" }],
      }),
    ).toBeUndefined();
  });
});

describe("pressRunKeys", () => {
  const terminal = { environmentId: "e", coreId: "c", address: "t1" };
  const sessions = (input: (address: string, sent: unknown) => Promise<void>) =>
    ({ find: async () => ({ input }) }) as unknown as CoreSessions;

  it("presses each key on its own, then types the text", async () => {
    const sent: unknown[] = [];
    const core = sessions(async (_address, input) => void sent.push(input));
    await expect(
      pressRunKeys(core, { terminal, keys: ["esc"], text: "Use pnpm" }, AbortSignal.timeout(5_000)),
    ).resolves.toEqual({ sent: true });
    expect(sent).toEqual([{ keys: ["esc"] }, { text: "Use pnpm" }]);
  });

  it("reports a key core refused as not sent", async () => {
    const core = sessions(async () => {
      throw new Error("gone");
    });
    await expect(
      pressRunKeys(core, { terminal, keys: ["1"] }, AbortSignal.timeout(5_000)),
    ).resolves.toEqual({ sent: false, reason: "send_failed" });
  });
});
