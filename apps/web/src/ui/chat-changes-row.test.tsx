import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";

import { ChatChangesRow } from "./chat-changes-row.tsx";

const entry = {
  kind: "changes",
  id: "changes-1",
  files: [
    { path: "src/ui/a.ts", added: 16, removed: 4, open: { file: "/repo/src/ui/a.ts", diff: true } },
    { path: "b.ts", added: 2, removed: 0 },
  ],
  added: 18,
  removed: 4,
} as const;

describe("ChatChangesRow", () => {
  test("lists the turn's files in a card and opens a file's diff from its row (decision 0150)", () => {
    const onOpenFile = vi.fn();
    render(<ChatChangesRow entry={entry} onOpenFile={onOpenFile} />);
    const card = screen.getByRole("region", { name: "Files changed in this turn" });
    expect(card.textContent).toContain("Edited 2 files+18−4");
    fireEvent.click(screen.getByRole("button", { name: "src/ui/a.ts, 16 added, 4 removed" }));
    expect(onOpenFile).toHaveBeenCalledWith({ file: "/repo/src/ui/a.ts", diff: true });
    // A file with nowhere to open is a plain row; Undo shows only on the latest turn.
    expect(screen.queryByRole("button", { name: /b\.ts/ })).toBeNull();
    expect(screen.getByText("b.ts")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });

  test("Undo on the latest turn hands the files to the thread", () => {
    const onUndo = vi.fn();
    render(<ChatChangesRow entry={{ ...entry, undo: true }} onUndo={onUndo} />);
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(onUndo).toHaveBeenCalledWith(entry.files);
  });
});
