import { act } from "react";
import { createRoot, type TestInstance } from "test-renderer";
import { expect, it, vi } from "vitest";

import { BotAnsweringPage } from "./bot-answering-page.tsx";

vi.mock("react-native", () => ({ Pressable: "Pressable", Text: "Text", View: "View" }));
vi.mock("../ui/index.ts", () => ({ Icon: "Icon" }));
vi.mock("../platform/theme/useThemeColors.ts", () => ({ useThemeColors: () => ({ fg: "#fff" }) }));

function textOf(node: TestInstance): string {
  return node.children.map((child) => (typeof child === "string" ? child : textOf(child))).join("");
}

it("offers two levels, and says on the page what Sigo does not do", () => {
  const onChange = vi.fn();
  const root = createRoot({ textComponentTypes: ["Text"] });
  act(() =>
    root.render(<BotAnsweringPage botName="Iris" level="answer_for_me" onChange={onChange} />),
  );
  const text = textOf(root.container);
  expect(text).toContain(
    "Iris answers your agents for you. The agent keeps your access; Sigo does not sandbox it.",
  );
  expect(text).toContain("Sigo cannot make sure");
  const levels = root.container.queryAll((node) => node.props.accessibilityRole === "radio");
  expect(levels.map((level) => level.props.accessibilityState.checked)).toEqual([true, false]);
  act(() => levels[1]?.props.onPress());
  expect(onChange).toHaveBeenCalledWith("ask_me_everything");
});
