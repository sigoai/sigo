// What closing a Space says it ends (decision 0184).
import { expect, it, vi } from "vitest";

import { closeQuestion } from "./space-menu.tsx";

vi.mock("react-native", () => ({ Alert: {}, View: "View" }));
vi.mock("../account/space-views.ts", () => ({}));
vi.mock("../account/space-actions.ts", () => ({}));
vi.mock("../environment/relay.ts", () => ({}));
vi.mock("../terminal-changes.tsx", () => ({}));
vi.mock("../ui/index.ts", () => ({}));

it.each([
  [0, 0, "What runs in it ends. Your files stay."],
  [1, 0, "1 agent is still working. Closing ends it."],
  [0, 2, "2 agents wait for you. Closing ends them."],
  [1, 1, "1 agent is still working and 1 agent waits for you. Closing ends them."],
])("says what closing ends with %i working and %i waiting", (working, waiting, says) => {
  expect(closeQuestion(working, waiting)).toBe(says);
});
