// Gallery: what a Bot does now, and what it did or could not do under its text (BotReply board, decision 0272).
import { summaryFailedLine } from "@sigo/bots/contract";
import { View } from "react-native";

import { BotNowLine } from "../../../bots/bot-chat-activity.tsx";
import { BotReplyNote } from "../../../ui/index.ts";
import { noop } from "../fixtures.ts";
import type { GalleryEntry } from "../gallery-types.ts";

export const botReplyGalleryEntry: GalleryEntry = {
  component: "BotReplyNote",
  states: [false, true].map((pending) => ({
    label: pending ? "state=summaryFailed pending" : "state=summaryFailed",
    render: () => (
      <View className="py-4">
        <BotReplyNote
          testID="gallery-summary-failed"
          text={summaryFailedLine("Iris")}
          action={{ label: "Try again", pending, run: noop }}
        />
      </View>
    ),
  })),
};

/** The seconds since it began, at the moment the state is shown. */
const STEPS = { thinking: ["Thinking", 1], step: ["Reading what was merged", 8] } as const;

export const botNowGalleryEntry: GalleryEntry = {
  component: "BotNowLine",
  states: [...Object.entries(STEPS), ["stepLong", ["Waiting for Linear", 80]] as const].map(
    ([state, [words, seconds]]) => ({
      label: `state=${state}`,
      render: () => (
        <View className="py-4">
          <BotNowLine words={words} since={Date.now() - seconds * 1000} />
        </View>
      ),
    }),
  ),
};
