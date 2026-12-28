import {
  completeConnectorOAuthRequestSchema,
  type CompleteConnectorOAuthRequest,
} from "./contract.ts";

export * from "./client/proto-connectors.ts";
export * from "./contract.ts";

/**
 * Reads what the account service's stateless `/oauth/callback` wrote into the fragment:
 * `code` or `error`, with `state` and `iss`. The Host daemon decides what it means.
 */
export function parseOAuthCallbackFragment(
  rawHash: string,
): CompleteConnectorOAuthRequest | undefined {
  const params = new URLSearchParams(rawHash.replace(/^#/, ""));
  const of = (name: string) => params.get(name) || undefined;
  const [code, error, issuer] = [of("code"), of("error"), of("iss")];
  if (code === undefined && error === undefined) return undefined;
  const parsed = completeConnectorOAuthRequestSchema.safeParse({
    state: of("state"),
    ...(code !== undefined && { code }),
    ...(error !== undefined && { error }),
    ...(issuer !== undefined && { issuer }),
  });
  return parsed.success ? parsed.data : undefined;
}
