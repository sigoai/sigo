export * from "./client/proto-connectors.ts";
export * from "./contract.ts";

/** Parsed OAuth callback parameters delivered in the URL fragment by Relay's stateless `/oauth/callback`. */
export interface OAuthCallbackFragment {
  readonly code?: string | undefined;
  readonly state?: string | undefined;
  readonly error?: string | undefined;
  readonly errorDescription?: string | undefined;
}

/** Parse `#code=...&state=...` or `#error=...` from a client OAuth return URL fragment. */
export function parseOAuthCallbackFragment(rawHash: string): OAuthCallbackFragment | undefined {
  const cleaned = rawHash.startsWith("#") ? rawHash.slice(1) : rawHash;
  if (!cleaned) return undefined;
  const params = new URLSearchParams(cleaned);
  const code = params.get("code") ?? undefined;
  const state = params.get("state") ?? undefined;
  const error = params.get("error") ?? undefined;
  const errorDescription = params.get("error_description") ?? undefined;
  if (!code && !error) return undefined;
  return {
    ...(code !== undefined && { code }),
    ...(state !== undefined && { state }),
    ...(error !== undefined && { error }),
    ...(errorDescription !== undefined && { errorDescription }),
  };
}
