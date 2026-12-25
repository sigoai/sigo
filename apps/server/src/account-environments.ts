import { readJsonBody } from "@sigo/accounts/server";
import {
  environmentLinkStatusRequestSchema,
  type EnvironmentLinkStatus,
} from "@sigo/relay/contract";
import { findEnvironmentLinkState } from "@sigo/relay/server";

import type { Database } from "./database.ts";
import type { RelayControlPort } from "./relay-control.ts";

const MAX_BODY = 1024;

/**
 * ENVIRONMENT_LINK_STATUS_PATH: lets an Environment locally query whether it is still linked to an Account.
 * Host daemon-only without CORS; answers whether the caller's known (environment, account) pair is still linked.
 */
export async function handleEnvironmentLinkStatus(
  request: Request,
  db: Database,
  relay: Pick<RelayControlPort, "isSuperseded">,
): Promise<Response> {
  if (request.method !== "POST") return new Response(null, { status: 405 });
  const parsed = environmentLinkStatusRequestSchema.safeParse(
    await readJsonBody(request, MAX_BODY),
  );
  if (!parsed.success)
    return Response.json(
      { error: "invalid_request" },
      {
        status: 400,
        headers: { "Cache-Control": "no-store" },
      },
    );
  const link = await findEnvironmentLinkState(db, parsed.data.environmentId);
  const { accountId, publicKey } = parsed.data;
  const owned = link?.accountId === accountId ? link : undefined;
  const superseded = !owned && (await relay.isSuperseded(parsed.data.environmentId, accountId));
  const body: EnvironmentLinkStatus = {
    linked: owned !== undefined,
    ...(superseded && { superseded }),
    ...(parsed.data.includeActive && { active: owned?.unlinking === false }),
    ...(publicKey && { keyMatches: publicKey === owned?.publicKey }),
  };
  return Response.json(body, {
    headers: { "Cache-Control": "no-store", ...(owned && { ETag: `"${owned.generation}"` }) },
  });
}
