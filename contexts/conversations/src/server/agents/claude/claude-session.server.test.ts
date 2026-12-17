import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { resolveClaudeConversation } from "./claude-session.ts";

let home: string;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "claude-home-"));
  await mkdir(join(home, "sessions"), { recursive: true });
  await mkdir(join(home, "projects", "-work-app"), { recursive: true });
});
afterEach(() => rm(home, { recursive: true, force: true }));

const SESSION = "11111111-2222-3333-4444-555555555555";

describe("Claude conversation mapping", () => {
  it("maps foreground pid -> sessionId -> transcript path", async () => {
    await writeFile(
      join(home, "sessions", "4242.json"),
      JSON.stringify({ pid: 4242, sessionId: SESSION, cwd: "/work/app" }),
    );
    const transcript = join(home, "projects", "-work-app", `${SESSION}.jsonl`);
    await writeFile(transcript, "");
    expect(await resolveClaudeConversation({ claudeHome: home, pid: 4242 })).toEqual({
      ok: true,
      pid: 4242,
      sessionId: SESSION,
      transcriptPath: transcript,
    });
  });

  it("is unavailable, never guessed, when the pid file is missing", async () => {
    await writeFile(join(home, "projects", "-work-app", `${SESSION}.jsonl`), "");
    expect(await resolveClaudeConversation({ claudeHome: home, pid: 999 })).toEqual({
      ok: false,
      reason: "no_conversation_for_pid",
    });
  });

  it("is unavailable without a foreground pid", async () => {
    expect(await resolveClaudeConversation({ claudeHome: home, pid: undefined })).toEqual({
      ok: false,
      reason: "no_foreground_process",
    });
  });

  it("reports a pid file that is not valid, and a transcript that does not exist yet", async () => {
    await writeFile(join(home, "sessions", "7.json"), "{nope");
    expect(await resolveClaudeConversation({ claudeHome: home, pid: 7 })).toEqual({
      ok: false,
      reason: "invalid_transcript_file",
    });
    await writeFile(
      join(home, "sessions", "8.json"),
      JSON.stringify({ pid: 8, sessionId: SESSION }),
    );
    expect(await resolveClaudeConversation({ claudeHome: home, pid: 8 })).toEqual({
      ok: false,
      reason: "transcript_not_found",
    });
  });

  it("rejects a session id that could escape the projects directory", async () => {
    await writeFile(
      join(home, "sessions", "9.json"),
      JSON.stringify({ pid: 9, sessionId: "../../x" }),
    );
    expect(await resolveClaudeConversation({ claudeHome: home, pid: 9 })).toEqual({
      ok: false,
      reason: "invalid_transcript_file",
    });
  });

  it("fails loudly on an unreadable pid file instead of calling it missing", async () => {
    const file = join(home, "sessions", "10.json");
    await writeFile(file, JSON.stringify({ pid: 10, sessionId: SESSION }));
    await chmod(file, 0o000);
    await expect(resolveClaudeConversation({ claudeHome: home, pid: 10 })).rejects.toMatchObject({
      code: "EACCES",
    });
  });
});
