import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";

import { ChatChangesRow } from "./chat-changes-row.tsx";

describe("ChatChangesRow", () => {
  test("sums the turn's files on one line and opens a file's changes from its row", () => {
    const onOpenFile = vi.fn();
    render(
      <ChatChangesRow
        entry={{
          kind: "changes",
          id: "changes-1",
          files: [
            {
              path: "src/a.ts",
              added: 16,
              removed: 4,
              open: { file: "/repo/src/a.ts", diff: true },
            },
            { path: "src/b.ts", added: 2, removed: 0 },
          ],
          added: 18,
          removed: 4,
        }}
        onOpenFile={onOpenFile}
      />,
    );
    const row = screen.getByRole("button", { name: "2 files changed+18−4" });
    expect(row).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("src/a.ts")).toBeNull();
    fireEvent.click(row);
    fireEvent.click(screen.getByRole("button", { name: "src/a.ts+16−4" }));
    expect(onOpenFile).toHaveBeenCalledWith({ file: "/repo/src/a.ts", diff: true });
    // A file with nowhere to open is a plain row.
    expect(screen.queryByRole("button", { name: /src\/b\.ts/ })).toBeNull();
    expect(screen.getByText("src/b.ts")).toBeTruthy();
  });
});
