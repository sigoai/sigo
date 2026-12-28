import { createPersistedStore } from "@sigo/state";
import { useStore } from "@sigo/state/react";
import { z } from "zod";

import { localPreferenceStorage } from "../preferences/local-preference-storage.ts";

// Bots that the person took out of the list on this device (decision 0227). They go on working, and one that needs
// the person is listed until it does not.

const MAX_HIDDEN = 500;

const hiddenBots = createPersistedStore({
  key: { name: "sigo:hidden-bots:v1", medium: "localStorage", retention: "device" },
  schema: z.array(z.string().min(1).max(256)).max(MAX_HIDDEN),
  defaultValue: [],
  register: true,
  storage: localPreferenceStorage,
});

export interface BotReference {
  readonly environmentId: string;
  readonly id: string;
}

export const botKey = ({ environmentId, id }: BotReference) => `${environmentId}/${id}`;

function write(keys: string[]) {
  try {
    hiddenBots.setState(keys);
  } catch {
    // Without storage the list stays as it is.
  }
}

export function useHiddenBots() {
  const keys = useStore(hiddenBots, (value) => value);
  return {
    isHidden: (bot: BotReference) => keys.includes(botKey(bot)),
    hide: (bot: BotReference) =>
      write([...keys.filter((key) => key !== botKey(bot)), botKey(bot)].slice(-MAX_HIDDEN)),
    showAll: () => write([]),
  };
}
