import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, test } from "vitest";

import { ChatPlanRow } from "./chat-plan-row.tsx";

describe("ChatPlanRow", () => {
  test("shows the plan as one line that opens to its tasks, each named with its state", () => {
    render(
      <ChatPlanRow
        entry={{
          kind: "plan",
          id: "plan-1",
          label: "Tasks 1/3",
          current: "Write the fix",
          tasks: [
            { key: "1", text: "Read the code", status: "completed" },
            { key: "2", text: "Write the fix", status: "in_progress" },
            { key: "3", text: "Run pnpm check", status: "pending" },
          ],
        }}
      />,
    );
    const line = screen.getByRole("button", { name: /^Tasks 1\/3\s*Write the fix$/ });
    expect(line.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("list")).toBeNull();

    fireEvent.click(line);
    const items = screen.getAllByRole("listitem").map((item) => item.getAttribute("aria-label"));
    expect(items).toEqual(["Read the code, done", "Write the fix, in progress", "Run pnpm check"]);
  });
});
