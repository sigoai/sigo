import { isRelayId } from "@sigo/relay/contract";
import { createPersistedStore } from "@sigo/state";
import { useStore } from "@sigo/state/react";
import { z } from "zod";

import { localPreferenceStorage } from "../preferences/local-preference-storage.ts";

const computerFilterStore = createPersistedStore({
  key: { name: "sigo:computer-filter", medium: "localStorage", retention: "device" },
  schema: z.string().refine((value) => value === "all" || isRelayId(value)),
  storage: localPreferenceStorage,
  defaultValue: "",
  decode: (raw) => raw,
  encode: (value) => value,
  register: true,
});

function setFilter(filter: string) {
  try {
    computerFilterStore.setState(filter);
  } catch {
    // Keep the current filter when storage rejects the update.
  }
}

/** Filter by a Computer, or show all Computers. */
export function useComputerFilter(defaultFilter = "all") {
  return { filter: useStore(computerFilterStore, (value) => value || defaultFilter), setFilter };
}
