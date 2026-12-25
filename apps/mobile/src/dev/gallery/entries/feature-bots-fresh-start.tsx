// Feature Gallery entry for `IOSBotChat` `state=fresh*` (`BotFreshStartContent`).
import type { FreshStart } from "@sigo/bots/headless";
import { View } from "react-native";

import { BotFreshStartContent } from "../../../bots/bot-fresh-start-sheet.tsx";
import { noop } from "../fixtures.ts";
import type { GalleryEntry } from "../gallery-types.ts";

function renderFreshStart(state: Partial<FreshStart>) {
  return (
    <View className="bg-surface-modal">
      <BotFreshStartContent
        botName="Iris"
        freshStart={{
          pending: false,
          problem: null,
          waiting: false,
          reset: noop,
          start: noop,
          ...state,
        }}
        onDone={noop}
      />
    </View>
  );
}

export const botFreshStartGalleryEntry: GalleryEntry = {
  component: "BotFreshStartContent",
  states: [
    { label: "state=fresh", render: () => renderFreshStart({}) },
    { label: "state=freshStarting", render: () => renderFreshStart({ pending: true }) },
    {
      label: "state=freshAnswering",
      render: () => renderFreshStart({ waiting: true, problem: "answering" }),
    },
    {
      label: "state=freshDeciding",
      render: () => renderFreshStart({ waiting: true, problem: "deciding" }),
    },
    {
      label: "state=freshOffline",
      render: () => renderFreshStart({ waiting: true, problem: "offline" }),
    },
    { label: "state=freshOutdated", render: () => renderFreshStart({ problem: "outdated" }) },
    { label: "state=freshUnconfirmed", render: () => renderFreshStart({ problem: "unconfirmed" }) },
  ],
};
