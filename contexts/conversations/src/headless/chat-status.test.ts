import { describe, expect, test } from "vitest";

import { CHAT_UNAVAILABLE_COPY, chatViewStatus } from "./chat-status.ts";

describe("Chat unavailable status copy", () => {
  test("explains Codex daemon mode and how to enable Chat", () => {
    const view = chatViewStatus({ status: "unavailable", reason: "codex_daemon_mode" });
    expect(view.status).toBe("unavailable");
    expect(view.detail).toContain("daemon mode");
    expect(view.detail).toContain("codex --no-daemon");
    expect(view.detail).toContain("Start Codex from Sigo");
    expect(view.detail).toContain("The terminal view still works.");
  });

  test("never mentions the Create menu in unavailable copy", () => {
    for (const copy of Object.values(CHAT_UNAVAILABLE_COPY)) {
      expect(copy).not.toContain("Create menu");
    }
  });
});
