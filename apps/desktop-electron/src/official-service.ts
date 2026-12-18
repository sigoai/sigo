import { readRelayOrigin } from "@sigo/relay/contract";

// Replaced at build time by tsdown from `VITE_SIGO_OFFICIAL_SERVICE`, the same value the Web build bakes in.
declare const __SIGO_OFFICIAL_SERVICE__: string | undefined;

/** Resolve the official Account Service, allowing runtime and build-time overrides. */
export function officialService(env: NodeJS.ProcessEnv = process.env): URL | undefined {
  const baked =
    typeof __SIGO_OFFICIAL_SERVICE__ === "string" ? __SIGO_OFFICIAL_SERVICE__ : undefined;
  return readRelayOrigin(env["SIGO_SERVICE_ORIGIN"] || baked || "https://api.sigo.sh");
}
