import { createPersistedStore } from "@sigo/state";
import { useStore } from "@sigo/state/react";
import { workspaceAddressSchema, workspaceNameSchema } from "@sigo/workspaces/contract";
import { z } from "zod";

import { localPreferenceStorage } from "../preferences/local-preference-storage.ts";

export const rememberedAddressSchema = z.object({
  address: workspaceAddressSchema,
  name: workspaceNameSchema,
});

const addresses = createPersistedStore({
  key: { name: "sigo:last-lark-address", medium: "localStorage", retention: "device" },
  schema: z.record(z.string(), rememberedAddressSchema),
  defaultValue: {},
  storage: localPreferenceStorage,
  register: true,
});

export function useLastLarkAddress(service: URL) {
  return useStore(addresses, (entries) => entries[service.origin]);
}

export function rememberLarkAddress(service: URL, value: z.infer<typeof rememberedAddressSchema>) {
  try {
    addresses.rehydrate();
    addresses.setState({ ...addresses.getState(), [service.origin]: value });
  } catch {
    // Storage may be unavailable in private browsing. Sign-in can still finish.
  }
}
