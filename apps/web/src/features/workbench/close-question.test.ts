// @vitest-environment node
import { expect, test } from "vitest";

import { closeQuestion } from "./close-question.ts";

test("asks only about agents that work or wait, by name when there is one", () => {
  expect(closeQuestion({ working: [], waiting: [] })).toBeUndefined();
  expect(closeQuestion({ working: ["Fix login"], waiting: [] })).toBe(
    "Fix login is still working. Closing ends it.",
  );
  expect(closeQuestion({ working: [], waiting: ["Fix login"] })).toBe(
    "Fix login waits for you. Closing ends it.",
  );
  expect(closeQuestion({ working: ["a", "b"], waiting: ["c"] })).toBe(
    "2 agents are still working and 1 agent waits for you. Closing ends them.",
  );
});
