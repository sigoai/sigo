import { mount, signal, Storage, View } from "nsh";
import { Window } from "nsh/desktop";
import type { SidebarInboxSliceVm } from "sigo-native";

import type { ChatSession } from "../chat-session.ts";
import { ChatPane } from "../ChatPane.tsx";
import { command, detail } from "./chat-samples.ts";
import type { ChatScene } from "./chat-scenes.ts";

/** What the capture asks a board fixture to show, one value for each axis of the board. */
export async function readFixtureState(): Promise<Readonly<Record<string, string>>> {
  try {
    const raw = await Storage.getItem("sigo_fixture_state");
    return raw ? (JSON.parse(raw) as Record<string, string>) : {};
  } catch {
    // Opened by hand, without storage.
    return {};
  }
}

const taken = () => Promise.resolve(null);

/** A computer that shows `scene` and takes everything. */
function stillSession(scene: ChatScene): ChatSession {
  return {
    rows: signal(scene.rows),
    view: signal(scene.view),
    retry: () => undefined,
    loadOlder: () => Promise.resolve(),
    readDetail: (id) => Promise.resolve(scene.details?.[id] ?? detail({ foot: "No output" })),
    readCommands: () =>
      Promise.resolve({
        commands: [
          command("/compact", "Make the conversation shorter", "[instructions]"),
          command("/model", "Choose the model"),
          command("/status", "Show version, model and account"),
        ],
        problem: null,
      }),
    readChoices: () =>
      Promise.resolve({
        choices: [
          { id: "opus", label: "Opus 5.6", description: "For complex work", current: true },
          { id: "haiku", label: "Haiku 5.5", description: "For quick answers", current: false },
        ],
        moreCommand: "/model",
        refusal: null,
      }),
    send: taken,
    putImage: () => Promise.resolve({ path: "/tmp/shot.png", refusal: null }),
    answer: taken,
    pressKey: taken,
    pressText: taken,
    stop: taken,
    set: taken,
  };
}

/** Draws one state of a board in a window of its own. */
export function mountChat(scene: ChatScene, inbox?: SidebarInboxSliceVm): void {
  mount(() => (
    <Window id="fixture" title="Chat" defaultSize={{ width: 720, height: 720 }}>
      <View class="flex-1 bg-surface-pane">
        <ChatPane
          paneId="fixture"
          terminal={() => ({ environmentId: "local", coreId: "core", terminalId: "t1" })}
          active={() => true}
          focused={() => true}
          computer={() => "MacBook Pro"}
          folder={() => "/Users/ada/code/sigo"}
          onOpenFile={() => undefined}
          onViewChanges={() => undefined}
          session={stillSession(scene)}
          inbox={() => inbox}
        />
      </View>
    </Window>
  ));
}
