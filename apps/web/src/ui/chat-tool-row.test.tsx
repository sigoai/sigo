import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";

import { ChatToolRow, type ChatTool } from "./chat-tool-row.tsx";

const output = (count: number) =>
  Array.from({ length: count }, (_, index) => ({ parts: [{ text: `line ${index + 1}` }] }));

describe("ChatToolRow", () => {
  test("reads its status to screen readers and expands in place to its output", () => {
    const tool: ChatTool = {
      id: "c",
      kind: "command",
      label: "pnpm test",
      summary: "Exit 1 · 3 tests failed",
      status: "failed",
      block: { label: "Command output", lines: output(3), lead: "Exit 1", rest: " · 21 s" },
    };
    render(<ChatToolRow tool={tool} />);
    const row = screen.getByRole("button", { name: /pnpm test/ });
    expect(row).toHaveAccessibleName(/failed/);
    expect(screen.queryByRole("region", { name: "Command output" })).toBeNull();
    fireEvent.click(row);
    expect(row).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("region", { name: "Command output" }).textContent).toContain("line 3");
    expect(screen.getByText("Exit 1")).toHaveClass("text-danger");
  });

  test("starts with its verb; a running call ends with a spinner, a failed one shows only its outcome in danger", () => {
    const row = (status: ChatTool["status"]) => {
      const failed = status === "failed";
      const { container, unmount } = render(
        <ChatToolRow
          tool={{
            id: "c",
            kind: "command",
            label: status === "running" ? "Running" : "Ran",
            command: "pnpm test",
            status,
            ...(failed && { outcome: "Exit 1", summary: "3 tests failed" }),
          }}
        />,
      );
      // Decision 0148: no chevron or kind icon before the words.
      // Wrapper, then the row, then its first part.
      const line = container.firstElementChild?.firstElementChild;
      const result = {
        first: line?.firstElementChild?.textContent,
        spinner: container.querySelector(".animate-spin") !== null,
        // Decision 0151: the call's own words stay quiet.
        commandDanger: screen.getByText("pnpm test").classList.contains("text-danger"),
        dangers: [...container.querySelectorAll(".text-danger")].map((node) => node.textContent),
      };
      unmount();
      return result;
    };
    expect(row("running")).toEqual({
      first: "Running",
      spinner: true,
      commandDanger: false,
      dangers: [],
    });
    expect(row("failed")).toEqual({
      first: "Ran",
      spinner: false,
      commandDanger: false,
      dangers: ["Exit 1"],
    });
    expect(row("done")).toEqual({
      first: "Ran",
      spinner: false,
      commandDanger: false,
      dangers: [],
    });
  });

  test("puts a failure's outcome after the command, or after the summary of any other call", () => {
    const words = (tool: ChatTool) => {
      const { container, unmount } = render(<ChatToolRow tool={tool} />);
      const text = container.firstElementChild?.firstElementChild?.textContent;
      unmount();
      return text;
    };
    const failed = { id: "c", status: "failed", outcome: "Exit 1" } as const;
    expect(
      words({
        ...failed,
        kind: "command",
        label: "Ran",
        command: "pnpm test",
        summary: "3 tests failed",
      }),
    ).toBe("Ranpnpm testExit 1 · 3 tests failed, failed");
    expect(
      words({ ...failed, kind: "file", label: "Read", summary: "a.ts", outcome: "File not found" }),
    ).toBe("Reada.ts · File not found, failed");
  });

  test("cuts a long body at twelve lines until Show all", () => {
    const tool: ChatTool = {
      id: "c",
      kind: "command",
      label: "pnpm check",
      status: "done",
      defaultExpanded: true,
      block: { label: "Command output", lines: output(20), total: 412 },
    };
    render(<ChatToolRow tool={tool} />);
    const region = screen.getByRole("region", { name: "Command output" });
    expect(region.textContent).toContain("line 12");
    expect(region.textContent).not.toContain("line 13");
    fireEvent.click(screen.getByRole("button", { name: "Show all 412 lines" }));
    expect(region.textContent).toContain("line 20");
    expect(screen.queryByRole("button", { name: /Show all/ })).toBeNull();
  });

  test("offers Open file in place of Show all when the caller can open files", () => {
    const tool: ChatTool = {
      id: "f",
      kind: "file",
      label: "Read",
      status: "done",
      defaultExpanded: true,
      block: { label: "File excerpt", lines: output(20), open: { file: "/w/a.ts", line: 12 } },
    };
    const onOpen = vi.fn();
    const { rerender } = render(<ChatToolRow tool={tool} onOpen={onOpen} />);
    expect(screen.queryByRole("button", { name: /Show all/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open file" }));
    expect(onOpen).toHaveBeenCalledWith({ file: "/w/a.ts", line: 12 });
    // Without an opener (no file peek here), the body still opens in place.
    rerender(<ChatToolRow tool={tool} />);
    expect(screen.queryByRole("button", { name: "Open file" })).toBeNull();
    expect(screen.getByRole("button", { name: "Show all 20 lines" })).toBeVisible();
  });

  test("names the diff action for an edit", () => {
    const tool: ChatTool = {
      id: "e",
      kind: "edit",
      label: "Edit",
      status: "done",
      defaultExpanded: true,
      block: { label: "Changes", lines: output(2), open: { file: "/w/a.ts", diff: true } },
    };
    render(<ChatToolRow tool={tool} onOpen={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Open diff" })).toBeVisible();
  });

  test("a closed edit shows six lines from its first change, without the hunk header; the rest opens in place (decision 0119)", () => {
    const line = (num: string, sign: "+" | "-" | " ", text: string) => ({
      num,
      sign,
      parts: [{ text }],
    });
    const tool: ChatTool = {
      id: "e",
      kind: "edit",
      label: "Edit",
      summary: "chat-thread.tsx",
      status: "done",
      block: {
        label: "Changes",
        lines: [
          { num: "", sign: " ", hunk: true, parts: [{ text: "@@ -10,9 +10,10 @@" }] },
          line("10", " ", "context before"),
          line("11", "-", "old one"),
          line("11", "+", "new one"),
          ...["12", "13", "14", "15", "16", "17"].map((num) => line(num, " ", `same ${num}`)),
        ],
      },
    };
    render(<ChatToolRow tool={tool} />);
    const preview = screen.getByRole("region", { name: "Changes, first 6 lines" });
    expect(preview).toHaveTextContent("old one");
    expect(preview).not.toHaveTextContent("context before");
    expect(preview).not.toHaveTextContent("@@");
    expect(preview).toHaveTextContent("same 15");
    expect(preview).not.toHaveTextContent("same 16");
    fireEvent.click(screen.getByRole("button", { name: "Show 3 more lines" }));
    expect(screen.queryByRole("region", { name: "Changes, first 6 lines" })).toBeNull();
    expect(screen.getByRole("region", { name: "Changes" })).toHaveTextContent("context before");
    expect(screen.getByRole("button", { name: /Edit/ })).toHaveAttribute("aria-expanded", "true");
  });

  test("a failed edit shows only its row", () => {
    render(
      <ChatToolRow
        tool={{
          id: "e",
          kind: "edit",
          label: "Edit",
          status: "failed",
          block: { label: "Changes", lines: [{ num: "1", sign: "+", parts: [{ text: "x" }] }] },
        }}
      />,
    );
    expect(screen.queryByRole("region")).toBeNull();
  });

  test("keeps thinking with nothing to show as a plain row without a dot", () => {
    render(<ChatToolRow tool={{ id: "k", kind: "thinking", label: "Thinking", thoughts: [] }} />);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByText("Thinking")).toBeInTheDocument();
    expect(document.querySelector(".rounded-capsule")).toBeNull();
  });

  test("lets the caller colour a file excerpt", () => {
    const renderLines = vi.fn(() => <span>coloured</span>);
    const tool: ChatTool = {
      id: "f",
      kind: "file",
      label: "Read",
      status: "done",
      defaultExpanded: true,
      block: { label: "File excerpt", lines: output(2), path: "a.ts" },
    };
    render(<ChatToolRow tool={tool} renderLines={renderLines} />);
    expect(renderLines).toHaveBeenCalledWith(tool.block?.lines, "a.ts");
    expect(screen.getByRole("region", { name: "File excerpt" }).textContent).toBe("coloured");
  });
});
