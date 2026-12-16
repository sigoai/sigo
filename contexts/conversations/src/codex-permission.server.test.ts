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

  it("words a network request as one and offers its four fixed choices (Codex reports it as `network-access <target>`)", () => {
    const network = {
      ...report,
      tool_input: { command: "pnpm i", description: "network-access registry.npmjs.org" },
    };
    expect(codexPermissionEntry(network, "s1", at)).toMatchObject({
      question: "Allow network access to registry.npmjs.org?",
      options: [
        { key: "1", text: "Yes, just this once" },
        { key: "2", text: "Yes, and allow this host for this conversation" },
        { key: "3", text: "Yes, and allow this host in the future" },
      ],
      escape: "No, and tell Codex what to do differently",
      command: "pnpm i",
    });
  });

  it("shows a patch's files and offers its three fixed choices", () => {
    const patch = [
      "*** Begin Patch",
      "*** Update File: /work/src/a.ts",
      "*** Move to: /work/src/b.ts",
      "@@ function main",
      " keep",
      "-old",
      "+new",
      "*** Add File: notes.md",
      "+hello",
      "*** Delete File: /work/gone.txt",
      "*** End Patch",
    ].join("\n");
    expect(
      codexPermissionEntry(
        { ...report, tool_name: "apply_patch", tool_input: { command: patch } },
        "s1",
        at,
      ),
    ).toEqual({
      id: "codex-permission-1797141001000",
      kind: "permission",
      toolUseId: "codex-permission-1797141001000",
      question: "Would you like to make the following edits?",
      options: [
        { key: "1", text: "Yes, proceed" },
        { key: "2", text: "Yes, and don't ask again for these files" },
        { key: "3", text: "No, and tell Codex what to do differently" },
      ],
      files: [
        {
          path: "src/a.ts",
          change: "update",
          moveTo: "src/b.ts",
          lines: ["@@ function main", " keep", "-old", "+new"],
        },
        { path: "notes.md", change: "add", lines: ["+hello"] },
        { path: "gone.txt", change: "delete", lines: [] },
      ],
      at: "2026-12-13T05:50:01.000Z",
    });
  });

  it("offers an MCP tool's Allow and Esc (Cancel), whose middle choices depend on the server's config", () => {
    expect(
      codexPermissionEntry(
        { ...report, tool_name: "mcp__linear__create_issue", tool_input: {} },
        "s1",
        at,
      ),
    ).toMatchObject({
      question: "Allow linear to run create_issue?",
      options: [{ key: "1", text: "Allow" }],
      escape: "Cancel",
    });
  });

  it("offers nothing for another conversation, an empty patch, or a request it cannot read", () => {
    expect(codexPermissionEntry(report, "s2", at)).toBeUndefined();
    expect(
      codexPermissionEntry(
        { ...report, tool_name: "apply_patch", tool_input: { command: "*** Begin Patch" } },
        "s1",
        at,
      ),
    ).toBeUndefined();
    expect(codexPermissionEntry({ ...report, tool_name: "write_stdin" }, "s1", at)).toBeUndefined();
    expect(codexPermissionEntry({ ...report, tool_input: {} }, "s1", at)).toBeUndefined();
    expect(codexPermissionEntry({ hook_event_name: "SessionStart" }, "s1", at)).toBeUndefined();
  });
});
