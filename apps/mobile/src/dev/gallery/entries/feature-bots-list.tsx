// Gallery: the page of the Bots tab under its bar, with the Bots of the IOSBotsList board.
import type { BotSummary } from "@sigo/bots/contract";
import type { BotListStatus } from "@sigo/bots/headless";
import { View } from "react-native";

import type { AccountBotEntry } from "../../../bots/bot-rows.ts";
import { BotsList, BotsNotice, type BotsListProps } from "../../../bots/bots-list.tsx";
import { FIXED_NOW, noop } from "../fixtures.ts";
import type { GalleryEntry } from "../gallery-types.ts";
import { galleryBot } from "./feature-bots-fixtures.ts";

const MINUTE = 60_000;

function entry(
  name: string,
  tone: BotSummary["avatar"]["tone"],
  preview: string,
  overrides: Partial<BotSummary> = {},
  rest: Partial<AccountBotEntry> = {},
): AccountBotEntry {
  return {
    environmentId: "mac-mini",
    environmentName: "Mac mini",
    online: true,
    ...rest,
    bot: galleryBot(name, tone, { lastMessagePreview: preview, ...overrides }),
  };
}

const QUESTION = "Add an index to the orders table?";
const ERROR = "Tracing checkout error 8F21";
const iris = entry("Iris", 1, QUESTION, { createdAt: 1, needsYouCount: 1 });
const sentry = entry("Sentry on-call", 3, ERROR, { createdAt: 2, inProgressCount: 1 });
const acceptance = entry("PR acceptance", 2, "", { createdAt: 3 });
const BOTS = [iris, sentry, acceptance];
const LONG = [
  ...BOTS,
  entry(
    "Nightly dependency updates for every package in the repository",
    3,
    "Updated 14 packages, two wait for a new major version",
    { createdAt: 4, lastActivityAt: FIXED_NOW - 360 * MINUTE },
  ),
  entry("Release notes", 2, "The draft for 0.2.0 is ready to read", {
    createdAt: 5,
    lastActivityAt: FIXED_NOW - 1_500 * MINUTE,
  }),
  entry("Flaky test watch", 3, "Running the suite for the fourth time", {
    createdAt: 6,
    inProgressCount: 1,
  }),
];

const STATES: Readonly<Record<string, Partial<BotsListProps>>> = {
  populated: {},
  empty: { entries: [] },
  localOffline: {
    entries: [
      iris,
      entry("Sentry on-call", 3, ERROR, { createdAt: 2 }, { online: false, queuedEvents: 2 }),
      acceptance,
    ],
  },
  quotaExhausted: {
    entries: [
      entry("Iris", 1, QUESTION, { createdAt: 1, runtime: "cloud" }, { quotaExhausted: true }),
      sentry,
      acceptance,
    ],
    onSeePlans: noop,
  },
  noConnection: { stale: "No connection. This is from 2 minutes ago." },
  loading: { entries: [], status: "loading" satisfies BotListStatus },
  long: { entries: LONG },
  deleting: {
    entries: [...BOTS, entry("Nova", 5, "", { id: "nova", createdAt: 4 })],
    deleting: new Set(["mac-mini:nova"]),
  },
  deleted: {},
};

export const botsListGalleryEntry: GalleryEntry = {
  component: "BotsList",
  states: Object.entries(STATES).map(([state, props]) => ({
    label: `state=${state}`,
    render: () => (
      <View
        className={
          props.entries?.length === 0 ? "h-[600px]" : state === "deleted" ? "pb-[64px]" : ""
        }
      >
        <BotsList
          entries={BOTS}
          now={FIXED_NOW}
          status="ready"
          onRetry={noop}
          onOpenBot={noop}
          onNewBot={noop}
          {...props}
        />
        {state === "deleted" && <BotsNotice text="Nova deleted" bottom={8} />}
      </View>
    ),
  })),
};
