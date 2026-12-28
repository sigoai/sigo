// Feature Gallery entries for `IOSBotChat` `state=asks|limits`.
import { View } from "react-native";

import { BotAnsweringPage, BotLimitsPage } from "../../../bots/bot-answering-page.tsx";
import type { GalleryEntry } from "../gallery-types.ts";

const saved = () => Promise.resolve();

function asks(level: "answer_for_me" | "ask_everything") {
  return {
    label: `page=asks, level=${level}`,
    render: () => (
      <View className="bg-surface-modal p-4">
        <BotAnsweringPage
          botName="Iris"
          level={level}
          guardrails={[]}
          onChangeLevel={saved}
          onChangeGuardrails={saved}
          onOpenLimits={() => undefined}
        />
      </View>
    ),
  };
}

export const botAnsweringGalleryEntry: GalleryEntry = {
  component: "BotAnsweringPage",
  states: [
    asks("answer_for_me"),
    asks("ask_everything"),
    {
      label: "page=limits",
      render: () => (
        <View className="bg-surface-modal p-4">
          <BotLimitsPage botName="Iris" />
        </View>
      ),
    },
  ],
};
