import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, test } from "vitest";

import { ChatToolGroup, chatToolGroupSummary } from "./chat-tool-group.tsx";
import type { ChatTool } from "./chat-tool-row.tsx";

const tool = (id: string, fields: Partial<ChatTool> & Pick<ChatTool, "kind">): ChatTool => ({
  id,
  label: id,
  status: fields.kind === "thinking" ? undefined : "done",
  ...fields,
});

describe("chatToolGroupSummary", () => {
  test("counts finished calls by kind in a fixed order, past tense, without thinking", () => {
    expect(
      chatToolGroupSummary([
        tool("s", { kind: "search" }),
        tool("c1", { kind: "command" }),
        tool("t", { kind: "thinking" }),
        tool("f", { kind: "file" }),
        tool("c2", { kind: "command" }),
        tool("e", { kind: "edit" }),
        tool("o", { kind: "other" }),
      ]),
    ).toEqual({
      label: "Ran 2 commands, read 1 file, edited 1 file, searched for 1 pattern, used 1 tool",
      current: undefined,
      currentIsCommand: false,
      failed: 0,
      interrupted: 0,
    });
  });

  test("while live, counts only finished calls and names the running one with its subject", () => {
    const summary = chatToolGroupSummary([
      tool("c1", { kind: "command" }),
      tool("python3 - <<'PY'", { kind: "command", status: "running" }),
    ]);
    expect(summary).toMatchObject({
      label: "Ran 1 command",
      current: "python3 - <<'PY'",
      currentIsCommand: true,
    });
    expect(
      chatToolGroupSummary([
        tool("Read", { kind: "file", status: "running", summary: "apps/web/a.ts" }),
        tool("Search", { kind: "search", status: "running", summary: '"x"' }),
      ]),
    ).toMatchObject({ label: "Running 2 tools", current: "Read apps/web/a.ts" });
  });

  test("keeps failures and interruptions visible, and does not count interrupted calls as run", () => {
    expect(
      chatToolGroupSummary([
        tool("a", { kind: "command", status: "failed" }),
        tool("b", { kind: "command", status: "interrupted" }),
        tool("c", { kind: "command" }),
      ]),
    ).toMatchObject({ label: "Ran 2 commands", failed: 1, interrupted: 1 });
    expect(
      chatToolGroupSummary([
        tool("a", { kind: "command", status: "interrupted" }),
        tool("b", { kind: "file", status: "interrupted" }),
      ]),
    ).toMatchObject({ label: "2 tool calls", interrupted: 2 });
  });

  test("reads a run of thinking alone as thoughts", () => {
    expect(
      chatToolGroupSummary([tool("a", { kind: "thinking" }), tool("b", { kind: "thinking" })])
        .label,
    ).toBe("Thought 2 times");
  });
});

describe("ChatToolGroup", () => {
  test("shows one line live, with the running call, and opens to the rows", () => {
    render(
      <ChatToolGroup
        tools={[
          tool("ls -la", { kind: "command" }),
          tool("pnpm test", { kind: "command", status: "running" }),
        ]}
      />,
    );
    const line = screen.getByRole("button", { name: /^Ran 1 command\s*pnpm test\s*, running$/ });
    expect(screen.queryByText("ls -la")).toBeNull();
    fireEvent.click(line);
    expect(line).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("group", { name: "Ran 1 command" })).toHaveTextContent("ls -la");
  });

  test("marks a finished group with a failure", () => {
    render(
      <ChatToolGroup
        tools={[tool("a", { kind: "command" }), tool("b", { kind: "command", status: "failed" })]}
      />,
    );
    expect(screen.getByText("· 1 failed")).toHaveClass("text-danger");
    // Open, the line has no fill (decision 0148), so the count keeps its danger above the failed row.
    fireEvent.click(screen.getByRole("button", { name: /^Ran 2 commands/ }));
    expect(screen.getByText("· 1 failed")).toHaveClass("text-danger");
  });
});
