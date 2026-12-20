import { relative } from "node:path";

import type { ImplementationSource } from "./conformance.ts";
import { e2eSource, workbenchSource } from "./design-shots.ts";
import { desktopNativeSource } from "./desktop-native-source.ts";
import { gallerySource } from "./gallery-source.ts";
import { simulatorSource } from "./simulator-source.ts";

export type SourceOptions = {
  /** Origin of an already running Gallery server; otherwise the Gallery is built and served from disk. */
  galleryOrigin?: string;
  /** Absolute design shot store directory (`recordDesignShot`). */
  shots: string;
  /** UDID or name of the iOS simulator for `mobile-gallery:` fixtures, when several are booted. */
  simulator?: string;
  /** Metro port serving this checkout to the simulator's dev build. */
  metroPort?: number;
};

/**
 * Implementation screenshot sources, in selection order: a state goes to the first source whose kind matches its fixture
 * and that accepts it (`selectSource`). One line per source; fixtures no source accepts are reported missing.
 */
export function implementationSources(
  root: string,
  options: SourceOptions,
): ImplementationSource[] {
  // Reasons name the store repo-relative, so reports read the same on every machine.
  const label = relative(root, options.shots) || ".";
  return [
    gallerySource(
      root,
      options.galleryOrigin === undefined ? {} : { origin: options.galleryOrigin },
    ),
    desktopNativeSource(options.shots, label),
    e2eSource(options.shots, label),
    workbenchSource(options.shots, label),
    simulatorSource({
      ...(options.simulator === undefined ? {} : { device: options.simulator }),
      ...(options.metroPort === undefined ? {} : { metroPort: options.metroPort }),
    }),
  ];
}
