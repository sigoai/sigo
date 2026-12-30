import { expect, it } from "vitest";

import { buildRowsForComputer } from "./models-screen-summary.ts";

it("a signed-out plan is only broken once it stops a Bot, and one that is not installed has no row", () => {
  const plan = (codingPlan: "claude-code" | "codex" | "antigravity", state: string) => ({
    codingPlan,
    displayName: codingPlan,
    readiness: { state, fix: null, checkedAt: 1 },
  });
  const brain = { mode: "subscription_cli", cliKind: "claude-code" };
  const overview = {
    codingPlans: [
      plan("codex", "sign_in_required"),
      plan("claude-code", "sign_in_required"),
      plan("antigravity", "not_found"),
    ],
    credentials: [],
    botModels: [{ botId: "bot_iris", brain, routineCheap: brain }],
  } as unknown as Parameters<typeof buildRowsForComputer>[0]["overview"];

  const rows = buildRowsForComputer({ overview, botNameById: new Map([["bot_iris", "Iris"]]) });
  expect(rows.map(({ id, line, broken, fix }) => ({ id, line, broken, fix }))).toEqual([
    {
      id: "plan:claude-code",
      line: "Signed out. Iris can't answer.",
      broken: true,
      fix: { kind: "sign_in" },
    },
    {
      id: "plan:codex",
      line: "Sign in to use your ChatGPT plan",
      broken: false,
      fix: undefined,
    },
  ]);
});
