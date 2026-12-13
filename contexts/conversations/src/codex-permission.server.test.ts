import { describe, expect, it } from "vitest";

import { codexPermissionEntry } from "./server/codex-permission.ts";

const at = new Date("2026-12-13T05:50:01.000Z");
/** As Codex 0.177.4 piped it to the PermissionRequest hook for an escalated command (captured 2026-12-13). */
const report = {
  session_id: "s1",
  turn_id: "t1",
  transcript_path: "/x.jsonl",
  cwd: "/work",
  hook_event_name: "PermissionRequest",
  model: "gpt",
  permission_mode: "default",
  tool_name: "Bash",
  tool_input: {
    command: "touch probe.txt",
    description: "Allow touch probe.txt in the current directory outside the read-only sandbox?",
  },
};

describe("codexPermissionEntry", () => {
  it("asks in the agent's words, shows the exact command, and offers only the choices Codex keys the same every time", () => {
    expect(codexPermissionEntry(report, "s1", at)).toEqual({
      id: "codex-permission-1797141001000",
      kind: "permission",
      toolUseId: "codex-permission-1797141001000",
      question: "Allow touch probe.txt in the current directory outside the read-only sandbox?",
      options: [{ key: "1", text: "Yes, proceed" }],
      escape: "No, and tell Codex what to do differently",
      command: "touch probe.txt",
      at: "2026-12-13T05:50:01.000Z",
    });
  });

  it("words a network request as one (Codex reports it as `network-access <target>`)", () => {
    const network = {
      ...report,
      tool_input: { command: "pnpm i", description: "network-access registry.npmjs.org" },
    };
    expect(codexPermissionEntry(network, "s1", at)).toMatchObject({
      question: "Allow network access to registry.npmjs.org?",
      options: [{ key: "1", text: "Yes, just this once" }],
      command: "pnpm i",
    });
  });

  it("offers nothing for another conversation, or a request whose choices it cannot name (patch, MCP)", () => {
    expect(codexPermissionEntry(report, "s2", at)).toBeUndefined();
    expect(
      codexPermissionEntry(
        { ...report, tool_name: "apply_patch", tool_input: { command: "*** Begin Patch" } },
        "s1",
        at,
      ),
    ).toBeUndefined();
    expect(codexPermissionEntry({ ...report, tool_input: {} }, "s1", at)).toBeUndefined();
    expect(codexPermissionEntry({ hook_event_name: "SessionStart" }, "s1", at)).toBeUndefined();
  });
});
