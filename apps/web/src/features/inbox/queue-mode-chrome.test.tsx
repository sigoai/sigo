import type { InboxEntry } from "@sigo/terminals/contract";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { QueueTerminalPanel } from "./queue-mode-chrome.tsx";

const AGY_PERMISSION_ENTRY: InboxEntry = {
  reference: { environmentId: "env-1", coreId: "core-1", terminalId: "t-agy" },
  createdAt: 1000,
  group: "attention",
  state: "needs_you",
  title: "Antigravity",
  agent: "antigravity",
  kind: "permission",
  message: "Run this command?",
  progress: null,
  since: 1500,
  turn: 2,
  parent: null,
  cwd: "/work/sigo",
  request: {
    reference: { environmentId: "env-1", coreId: "core-1", terminalId: "t-agy" },
    createdAt: 1000,
    turn: 2,
    blockedAt: 1500,
  },
  mark: { read: false, snoozedUntil: null, remindedAt: null, muted: false },
  permission: {
    question: "Run this command?",
    command: "touch probe.txt",
    options: [
      { key: "1", text: "Yes, run command" },
      {
        key: "2",
        text: "Yes, and always allow in this conversation for commands that start with 'touch'",
      },
      {
        key: "3",
        text: "Yes, and always allow for commands that start with 'touch' (Persist to settings.json)",
      },
      { key: "4", text: "No, cancel" },
    ],
    escape: "Cancel",
  },
};

describe("QueueTerminalPanel (SIGO-1036)", () => {
  it("renders agy permission command and all numbered options and sends the chosen key", () => {
    const onKey = vi.fn();
    const onOpen = vi.fn();
    render(
      <QueueTerminalPanel entry={AGY_PERMISSION_ENTRY} now={2000} onKey={onKey} onOpen={onOpen} />,
    );

    expect(screen.getByText("Run this command?")).toBeTruthy();
    expect(screen.getAllByText(/touch probe\.txt/).length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: /Yes, run command/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /No, cancel/ })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /Persist to settings\.json/ }));
    expect(onKey).toHaveBeenCalledWith("3");
  });
});
