import type { Models } from "@earendil-works/pi-ai";

import type { FauxBrainProviderHandle } from "./faux-provider.ts";

const providerModels = new WeakMap<FauxBrainProviderHandle, Models>();

/** Internal registry binding a Pi-free `FauxBrainProviderHandle` to its `pi-ai` `Models` instance. */
export function bindFauxModels(handle: FauxBrainProviderHandle, models: Models): void {
  providerModels.set(handle, models);
}

/** Resolve the `pi-ai` `Models` instance registered for a `FauxBrainProviderHandle`. */
export function resolveFauxModels(handle: FauxBrainProviderHandle): Models {
  const models = providerModels.get(handle);
  if (!models) {
    throw new Error("Invalid FauxBrainProviderHandle: create it via createFauxBrainProvider().");
  }
  return models;
}
