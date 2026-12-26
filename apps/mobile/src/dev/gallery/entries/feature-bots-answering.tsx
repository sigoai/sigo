// Feature Gallery entry for `IOSBotChat` `page=answers` (`BotAnsweringPage`), which no screen opens yet (SIGO-1328).
import { View } from "react-native";

import { BotAnsweringPage } from "../../../bots/bot-answering-page.tsx";
import { noop } from "../fixtures.ts";
import type { GalleryEntry } from "../gallery-types.ts";

export const botAnsweringGalleryEntry: GalleryEntry = {
  component: "BotAnsweringPage",
  states: [
    {
      label: "page=answers",
      render: () => (
        <View className="bg-surface-canvas">
          <BotAnsweringPage botName="Iris" level="answer_for_me" onChange={noop} />
        </View>
      ),
    },
    {
      label: "Being saved",
      render: () => (
        <View className="bg-surface-canvas">
          <BotAnsweringPage botName="Iris" level="ask_me_everything" disabled onChange={noop} />
        </View>
      ),
    },
  ],
};
