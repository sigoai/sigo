// Test support only (ADR-0057): a scripted brain provider for unit and integration tests.
// Production code never imports this entry; `sigo/no-test-doubles` enforces it in `pnpm check`.
import {
  createBrainProviderRegistry,
  resolveProviderRegistryBinding,
  type BrainProviderRegistryHandle,
} from "../brain-provider-registry.ts";
import { resolveFauxModels, type FauxBrainProviderHandle } from "./faux-provider.ts";

export {
  createFauxBrainProvider,
  type CreateFauxBrainProviderOptions,
  type FauxBrainProviderHandle,
  type FauxBrainStaticStep,
  type FauxBrainStep,
  type FauxRecordedMessage,
  type FauxRecordedRequest,
} from "./faux-provider.ts";

/** Register a scripted provider in a brain provider registry. */
export function registerFauxProvider(
  registry: BrainProviderRegistryHandle,
  faux: FauxBrainProviderHandle,
): void {
  const binding = resolveProviderRegistryBinding(registry);
  for (const provider of resolveFauxModels(faux).getProviders()) {
    binding.addProvider(provider);
  }
}

/** A brain provider registry holding only the given scripted provider. */
export function createFauxProviderRegistry(
  faux: FauxBrainProviderHandle,
): BrainProviderRegistryHandle {
  const registry = createBrainProviderRegistry();
  registerFauxProvider(registry, faux);
  return registry;
}
