import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, test } from "vitest";

import { ChatToolGroup } from "./chat-tool-group.tsx";
import type { ChatTool } from "./chat-tool-row.tsx";

const tool = (id: string, fields: Partial<ChatTool> & Pick<ChatTool, "kind">): ChatTool => ({
  id,
  label: id,
  status: fields.kind === "thinking" ? undefined : "done",
  ...fields,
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
    expect(screen.getByText("(1 failed)")).toHaveClass("text-danger");
    // Open, the line has no fill (decision 0148), so the count keeps its danger above the failed row.
    fireEvent.click(screen.getByRole("button", { name: /^Ran 2 commands/ }));
    expect(screen.getByText("(1 failed)")).toHaveClass("text-danger");
  });
});
