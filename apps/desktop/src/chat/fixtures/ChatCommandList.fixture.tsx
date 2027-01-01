import { mount, View } from "nsh";
import { Window } from "nsh/desktop";

import { createChatModel } from "../chat-model.ts";
import type { ChatSession } from "../chat-session.ts";
import { ChatComposer } from "../ChatComposer.tsx";
import { COMMAND_LISTS, notListed } from "./chat-command-lists.ts";
import { limitsScene } from "./chat-scenes.ts";
import { readFixtureState, stillSession } from "./mount-chat.tsx";

export const FIXTURE_BOARD = "ChatComposer";
export const FIXTURE_WINDOW_ID = "fixture";
export const FIXTURE_SIZE = { width: 640, height: 380 } as const;
export const FIXTURE_THEMES = ["dark", "light"] as const;
export const FIXTURE_STATES = [
  { agent: "claude", state: "command" },
  { agent: "claude", state: "commandFilter" },
  { agent: "claude", state: "commandLoading" },
  { agent: "claude", state: "commandNone" },
  { agent: "claude", state: "commandFailed" },
  { agent: "codex", state: "command" },
  { agent: "codex", state: "commandFilter" },
  { agent: "codex", state: "skill" },
  { agent: "codex", state: "skillFilter" },
] as const;

/** What is in the field, for the menu to open. */
const DRAFTS: Readonly<Record<string, string>> = {
  commandFilter: "/de",
  commandNone: "/dpl",
  skill: "$",
  skillFilter: "$de",
};

const { agent = "claude", state = "command" } = await readFixtureState();
const codex = agent === "codex";

const readCommands: ChatSession["readCommands"] = () => {
  if (state === "commandLoading") return new Promise(() => undefined);
  if (state === "commandFailed") {
    return Promise.resolve(notListed("Claude Code did not answer in time."));
  }
  return Promise.resolve(codex ? COMMAND_LISTS.codex : COMMAND_LISTS.claude);
};
const scene = limitsScene("normal", Date.now());
const shown = scene.view.state && {
  ...scene.view.state,
  agent,
  agentName: codex ? "Codex" : "Claude Code",
};
const session = {
  ...stillSession({ ...scene, view: { ...scene.view, state: shown } }),
  readCommands,
};

function Composer() {
  const chat = createChatModel({
    session,
    active: () => true,
    computer: () => "MacBook Pro",
    onSent: () => undefined,
  });
  chat.compose.setValue(DRAFTS[state] ?? "/");
  return (
    <ChatComposer
      chat={chat}
      computer={() => "MacBook Pro"}
      place={() => "t1"}
      approval={() => null}
      inFront={() => true}
      takesKeys={() => false}
      step={() => "none"}
      nextName={() => ""}
      onNext={() => undefined}
      onOpenFile={() => undefined}
      floats={() => false}
      onHeight={() => undefined}
    />
  );
}

mount(() => (
  <Window id="fixture" title="Chat" defaultSize={FIXTURE_SIZE}>
    <View class="flex-1 justify-end bg-surface-pane">
      <Composer />
    </View>
  </Window>
));
