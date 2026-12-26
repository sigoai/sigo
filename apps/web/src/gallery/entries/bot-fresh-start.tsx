import type { FreshStart } from "@sigo/bots/headless";

import { BotFreshStartDialog } from "../../features/bots/bot-fresh-start.tsx";
import type { GalleryGroup } from "../entry.ts";
import { GalleryState } from "../gallery-frame.tsx";

const noop = () => undefined;

// DeskBotChat `fresh` (decision 0205). A modal covers the page, so each entry holds one state.

function freshStartState(title: string, code: string, state: Partial<FreshStart>) {
  return function BotFreshStartGallery() {
    return (
      <GalleryState title={title} code={code}>
        <BotFreshStartDialog
          botName="Iris"
          freshStart={{
            pending: false,
            problem: null,
            waiting: false,
            reset: noop,
            start: noop,
            ...state,
          }}
          onClose={noop}
          onDone={noop}
        />
      </GalleryState>
    );
  };
}

export const botFreshStartEntries = {
  "bot-fresh-start": { covers: [], render: freshStartState("Confirm", "fresh=confirm", {}) },
  "bot-fresh-start-waiting": {
    covers: [],
    render: freshStartState("Waits for a decision", "fresh=deciding", {
      waiting: true,
      problem: "deciding",
    }),
  },
  "bot-fresh-start-failed": {
    covers: [],
    render: freshStartState("The computer needs an update", "fresh=outdated", {
      problem: "outdated",
    }),
  },
} satisfies GalleryGroup;
