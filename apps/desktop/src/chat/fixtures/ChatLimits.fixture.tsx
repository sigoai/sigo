import { mount, View } from "nsh";
import { Window } from "nsh/desktop";

import { ChatLimits } from "../ChatLimits.tsx";
import { limitsOf } from "./chat-scenes.ts";
import { readFixtureState } from "./mount-chat.tsx";

export const FIXTURE_BOARD = "ChatLimits";
export const FIXTURE_WINDOW_ID = "fixture";
export const FIXTURE_SIZE = { width: 360, height: 380 } as const;
export const FIXTURE_THEMES = ["dark", "light"] as const;
export const FIXTURE_STATES = [
  { platform: "desk", reading: "normal" },
  { platform: "desk", reading: "near" },
  { platform: "desk", reading: "used" },
  { platform: "desk", reading: "credits" },
  { platform: "desk", reading: "startedAgain" },
  { platform: "desk", reading: "old" },
  { platform: "desk", reading: "groups" },
] as const;

const { reading = "normal" } = await readFixtureState();
const limits = limitsOf(reading, Date.now());

mount(() => (
  <Window id={FIXTURE_WINDOW_ID} title="ChatLimits" defaultSize={FIXTURE_SIZE}>
    <View class="flex-1 items-end justify-end bg-surface-pane p-4">
      <ChatLimits limits={() => limits} agentName={() => "Claude Code"} initialOpen />
    </View>
  </Window>
));
