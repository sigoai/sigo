import type { BotDocument, MemoryReceipt } from "@sigo/bots/contract";
import { act } from "react";
import { expect, it, vi } from "vitest";

import { render } from "../test/chat-harness.ts";
import { BotMemoryLines } from "./bot-memory-lines.tsx";

vi.mock("react-native", async () => (await import("../test/bot-chat.tsx")).reactNativeMock());

it("has the button of a line that wraps over its label, at the end of the last words", () => {
  const receipt: MemoryReceipt = {
    kind: "memory_receipt",
    id: "receipt",
    createdAt: 1,
    after: "Refund answers are short and friendly.",
  };
  const memory: BotDocument = {
    kind: "memory",
    fileName: "MEMORY.md",
    content: "",
    updatedAt: 1,
    updatedBy: "bot",
    undoableChanges: [receipt.id],
    undoneChanges: [],
  };
  const { container } = render(
    <BotMemoryLines receipts={[receipt]} documents={[memory]} onOpen={vi.fn()} onUndo={vi.fn()} />,
  );
  const [words] = container.queryAll((node) => Boolean(node.props["onTextLayout"]));
  const line = (y: number, width: number) => ({ x: 0, y, width, height: 20 });
  const layout = { nativeEvent: { lines: [line(0, 300), line(20, 120)] } };
  act(() => (words?.props["onTextLayout"] as (event: typeof layout) => void)(layout));
  const [undo] = container.queryAll(
    (node) => node.props["accessibilityLabel"] === `Undo: ${receipt.after}`,
  );
  const style = Object.assign({}, ...[undo?.props["style"]].flat()) as Record<string, number>;
  // The label ends at 120, in the second line.
  expect(style).toMatchObject({ width: 64, height: 48, left: 69, top: 20 });
});
