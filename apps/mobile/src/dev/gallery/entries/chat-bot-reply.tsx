// Gallery: what a Bot did or could not do, under its text (BotReply board, decision 0272).
import { summaryFailedLine } from "@sigo/bots/contract";
import { View } from "react-native";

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
