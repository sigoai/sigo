// Gallery: an answer that is not a plain finished text, and the line under it (BotReply board, decision 0277).
import { summaryFailedLine } from "@sigo/bots/contract";
import { View } from "react-native";

import {
  BotReplyBubble,
  BotStoppedNote,
  BotWithdrawnReply,
} from "../../../bots/bot-reply-bubble.tsx";
import { BotReplyNote } from "../../../ui/index.ts";
import { noop } from "../fixtures.ts";
import type { GalleryEntry } from "../gallery-types.ts";

const NOTES = "Sigo 0.2.0 lets a Bot look after several conversations at once.";
const NEWEST = " And a terminal opens the way you left it";

const TEXTS: GalleryEntry["states"] = [
  {
    label: "state=writing",
    render: () => <BotReplyBubble text={NOTES + NEWEST} streaming fresh={NEWEST.length} />,
  },
  {
    label: "state=stopped",
    render: () => (
      <View className="gap-[8px]">
        <BotReplyBubble text={NOTES} />
        <BotStoppedNote />
      </View>
    ),
  },
  {
    label: "state=withdrawn",
    render: () => (
      <BotWithdrawnReply
        text="The release notes are done. I also posted them in #eng, so that the team can read along."
        botName="Iris"
        onTryAgain={noop}
      />
    ),
  },
];

export const botReplyGalleryEntry: GalleryEntry = {
  component: "BotReplyNote",
  states: TEXTS.concat(
    [false, true].map((pending) => ({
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
  ),
};
