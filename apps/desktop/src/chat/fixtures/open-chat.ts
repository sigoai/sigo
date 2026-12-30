import { AGENT_COMMAND_KIND, AGENT_COMMAND_SOURCE } from "@sigo/commands/agent";
import { open } from "nsh/test";

import { makeFixtureSidebarInbox } from "../../shell/fixture-snapshots.ts";
import type { ChatCommands } from "../chat-state.ts";
import type { ChatPaneFixture } from "../ChatPane.fixture.tsx";
import { detail, PHASE, reply, status, view, you } from "./chat-samples.ts";

export const FIELD = "id:chat-composer-input";
export const SEND = "id:chat-composer-send";
/** 9 December 2026, 9:00 where the test runs. */
export const NOW = new Date(2026, 11, 9, 9, 0).getTime();
export const TALK = [you("u1", "Fix the build"), reply("a1", "Looking at it now")];
export const IDLE = view(status(PHASE.idle()));

type Says = ChatPaneFixture["says"][number];
type Reply = (...args: unknown[]) => unknown;

/** The name that the wire code of a command has. */
function label(values: Record<string, number>, code: number): string {
  return Object.keys(values).find((name) => values[name] === code) ?? "unspecified";
}

/** Opens a Chat pane over a computer that the test plays: what it says, and what it answers. */
export async function openChat(
  says: readonly Partial<Says>[],
  replies: Record<string, Reply> = {},
  inbox: ChatPaneFixture["inbox"] = makeFixtureSidebarInbox(),
) {
  const calls: unknown[][] = [];
  const answers =
    (name: string, taken: unknown = null) =>
    async (_view: unknown, ...args: unknown[]) => {
      calls.push([name, ...args]);
      return (await replies[name]?.(...args)) ?? taken;
    };
  const app = await open("./ChatPane.fixture.tsx", {
    platform: "macos",
    width: 900,
    height: 800,
    reducedMotion: true,
    clock: { time: NOW },
    storage: {
      sigo_fixture_state: JSON.stringify({
        says: says.map((one) => ({ rows: TALK, view: IDLE, ...one })),
        inbox,
      }),
    },
    modules: {
      nsh: {
        openUrl: async (url: unknown) => {
          calls.push(["openUrl", url]);
          return { opened: true };
        },
      },
      "sigo-native": {
        "SigoChat.retry": () => calls.push(["retry"]),
        "SigoChat.loadOlder": () => calls.push(["loadOlder"]),
        "SigoChat.readDetail": answers("readDetail", detail({ foot: "No output" })),
        "SigoChat.readCommands": async (viewId: unknown) => {
          const list = (await answers("readCommands", { commands: [], problem: null })(
            viewId,
          )) as ChatCommands;
          return {
            ...list,
            commands: list.commands.map((command) =>
              Object.assign({}, command, {
                kind: label(AGENT_COMMAND_KIND, command.kind),
                source: label(AGENT_COMMAND_SOURCE, command.source),
              }),
            ),
          };
        },
        "SigoChat.readChoices": answers("readChoices"),
        "SigoChat.send": answers("send"),
        "SigoChat.answer": answers("answer"),
        "SigoChat.pressKey": answers("pressKey"),
        "SigoChat.pressText": answers("pressText"),
        "SigoChat.stop": answers("stop"),
        "SigoChat.set": answers("set"),
        "SigoChat.putImage": answers("putImage"),
        "SigoFiles.openExternally": answers("openExternally"),
        "SigoFiles.revealInFinder": answers("revealInFinder"),
        "SigoFiles.openInFinder": answers("openInFinder"),
        "SigoFiles.readChange": async (path: unknown) => `patch of ${String(path)}`,
        "SigoInbox.decideOperationApproval": async (...args: unknown[]) => {
          calls.push(["decide", ...args]);
          return (await replies["decide"]?.()) ?? "executing";
        },
      },
    },
  });
  await app.waitFor("id:chat-composer");
  /** What was done, without what a menu reads by itself. */
  const done = () => calls.filter(([name]) => !String(name).startsWith("read"));
  return { app, calls, done };
}
