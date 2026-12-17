import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach } from "vitest";

import { decodeConversationsResponse, type ConversationsResponse } from "./contract.ts";
import {
  createConversationChannelSession,
  type ConversationTerminalFacts,
} from "./server/conversation-channel-session.ts";

export const SESSION = "11111111-2222-3333-4444-555555555555";
export const REF = { environmentId: "env", coreId: "core", terminalId: "t1" };

export const user = (uuid: string, text: string): string =>
  JSON.stringify({
    type: "user",
    uuid,
    isSidechain: false,
    message: { role: "user", content: text },
  }) + "\n";
export const assistant = (uuid: string, text: string): string =>
  JSON.stringify({
    type: "assistant",
    uuid,
    isSidechain: false,
    message: { role: "assistant", content: [{ type: "text", text }] },
  }) + "\n";

export let home: string;
export let transcript: string;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "chat-channel-"));
  await mkdir(join(home, "sessions"), { recursive: true });
  await mkdir(join(home, "projects", "-work"), { recursive: true });
  transcript = join(home, "projects", "-work", `${SESSION}.jsonl`);
  await writeFile(
    join(home, "sessions", "100.json"),
    JSON.stringify({ pid: 100, sessionId: SESSION }),
  );
});
afterEach(() => rm(home, { recursive: true, force: true }));

type SessionOptions = Parameters<typeof createConversationChannelSession>[0];

export interface ConversationHarness {
  readonly sent: ConversationsResponse[];
  readonly closed: string[];
  readonly session: ReturnType<typeof createConversationChannelSession>;
  open(id?: number): void;
}

export function harness(
  facts: ConversationTerminalFacts | undefined,
  send?: SessionOptions["send"],
  saveImage?: SessionOptions["saveImage"],
  more?: Pick<SessionOptions, "mayControl" | "stop" | "readScreen">,
): ConversationHarness {
  const sent: ConversationsResponse[] = [];
  const closed: string[] = [];
  const session = createConversationChannelSession({
    ...more,
    claudeHome: home,
    codexReports: join(home, "codex-reports"),
    bridges: join(home, "bridges"),
    latestCount: 2,
    notStartedPollMs: 20,
    resolveTerminal: async () => facts,
    send,
    saveImage,
    transport: {
      send: (text) => {
        const frame = decodeConversationsResponse(text);
        if (!frame) throw new Error(`invalid server frame: ${text}`);
        sent.push(frame);
      },
      close: (reason) => closed.push(reason),
    },
  });
  const open = (id = 1) => session.receive(JSON.stringify({ id, op: "open", reference: REF }));
  return { sent, closed, session, open };
}

export const claude: ConversationTerminalFacts = { app: "claude-code", pid: 100 };
