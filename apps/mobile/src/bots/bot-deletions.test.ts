import { AccessibilityInfo, Alert } from "react-native";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { botDeletionsStore, deleteBotFromList } from "./bot-deletions.ts";

vi.mock("react-native", () => ({
  AccessibilityInfo: { announceForAccessibility: vi.fn() },
  Alert: { alert: vi.fn() },
}));

const nova = { environmentId: "mac", botId: "nova", name: "Nova" };
const iris = { environmentId: "mac", botId: "iris", name: "Iris" };
const shown = () => {
  const { deleting, notice } = botDeletionsStore.getState();
  return { deleting: [...deleting], notice };
};

beforeEach(() => {
  vi.useFakeTimers();
  botDeletionsStore.setState({ deleting: new Set() }, true);
});
afterEach(() => vi.useRealTimers());

it("marks the row until the computer answers, then says so for a while", async () => {
  const answer = Promise.withResolvers<void>();
  const done = deleteBotFromList(nova, () => answer.promise);
  expect(shown()).toEqual({ deleting: ["mac:nova"], notice: undefined });
  answer.resolve();
  await done;
  expect(shown()).toEqual({ deleting: [], notice: "Nova deleted" });
  expect(AccessibilityInfo.announceForAccessibility).toHaveBeenCalledWith("Nova deleted");
  vi.advanceTimersByTime(4_000);
  expect(shown().notice).toBeUndefined();
});

it("gives the row back and says so when that did not work", async () => {
  await deleteBotFromList(nova, () => Promise.reject(new Error("offline")));
  expect(shown()).toEqual({ deleting: [], notice: undefined });
  expect(Alert.alert).toHaveBeenCalledWith(
    "Could not delete Nova",
    "Check the connection to Nova and try again.",
  );
});

it("keeps the notice of a later deletion for its own time", async () => {
  await deleteBotFromList(nova, async () => undefined);
  vi.advanceTimersByTime(3_000);
  await deleteBotFromList(iris, async () => undefined);
  vi.advanceTimersByTime(1_000);
  expect(shown().notice).toBe("Iris deleted");
  vi.advanceTimersByTime(3_000);
  expect(shown().notice).toBeUndefined();
});
