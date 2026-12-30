import { createStore } from "@sigo/state";

import type { AccountBotEntry } from "./bot-rows.ts";

/** The Bots of the account for pages over the first ones, as `accountInboxesStore` is for the agents. */
export const accountBotsStore = createStore<readonly AccountBotEntry[]>(() => [], {
  register: true,
});
