import { DESKTOP_PROTOCOL } from "@sigo/accounts/contract";
import {
  completeConnectorOAuth,
  parseOAuthCallbackFragment,
  startConnectorOAuth,
  type CompleteConnectorOAuthResponse,
} from "@sigo/connectors/client";
import { connectorErrorText } from "@sigo/connectors/headless";
import type { DaemonRpcClient } from "@sigo/daemon-protocol";
import { z } from "zod";

import { leaveApp, pageOrigin } from "../account/page-location.ts";

// The browser half of a sign-in to a connector (ADR-0107). The page of the service opens in this
// tab, or in the system browser from Desktop, and the account service sends the browser back here.

const PENDING_SIGN_IN_KEY = "sigo:connector-sign-in";

const connectorSignInSchema = z.object({
  /** Service that this computer is reached through. */
  service: z.string().optional(),
  environmentId: z.string().min(1),
  botId: z.string().min(1),
  connectorId: z.string().min(1),
  /** Name of the connector, for the page that the browser comes back to. */
  name: z.string().min(1),
  /** The connection to sign in again. */
  reconnectConnectionId: z.string().min(1).optional(),
});
export type ConnectorSignIn = z.infer<typeof connectorSignInSchema>;

const pendingSignInSchema = connectorSignInSchema.extend({ state: z.string().min(1) });

/** Opens the sign-in page of the connector. Rejects when the Host daemon cannot start one. */
export async function beginConnectorSignIn(
  rpc: DaemonRpcClient,
  signIn: ConnectorSignIn,
  host: boolean,
): Promise<void> {
  const { state, authorizeUrl } = await startConnectorOAuth(rpc, {
    connectorId: signIn.connectorId,
    botId: signIn.botId,
    returnTo: host ? `${DESKTOP_PROTOCOL}://oauth/callback` : `${pageOrigin()}/oauth/callback`,
    ...(signIn.reconnectConnectionId !== undefined && {
      reconnectConnectionId: signIn.reconnectConnectionId,
    }),
  });
  sessionStorage.setItem(PENDING_SIGN_IN_KEY, JSON.stringify({ ...signIn, state }));
  leaveApp(authorizeUrl);
}

/** What came back from the browser, and the sign-in of this tab that it answers. */
export interface ReturnedSignIn {
  readonly signIn: ConnectorSignIn;
  complete(rpc: DaemonRpcClient): Promise<CompleteConnectorOAuthResponse>;
}

/**
 * Reads the answer in `fragment`. It counts only for the sign-in that this tab started: anybody can
 * make a link that ends here, and its code would connect the account of somebody else.
 */
export function takeReturnedSignIn(fragment: string): ReturnedSignIn | undefined {
  const answer = parseOAuthCallbackFragment(fragment);
  const pending = readPending();
  if (!answer || !pending || pending.state !== answer.state) return undefined;
  sessionStorage.removeItem(PENDING_SIGN_IN_KEY);
  return {
    signIn: connectorSignInSchema.parse(pending),
    complete: (rpc) => completeConnectorOAuth(rpc, answer),
  };
}

function readPending(): z.infer<typeof pendingSignInSchema> | undefined {
  const raw = sessionStorage.getItem(PENDING_SIGN_IN_KEY);
  if (raw === null) return undefined;
  try {
    return pendingSignInSchema.safeParse(JSON.parse(raw)).data;
  } catch {
    // Not written by this version.
    return undefined;
  }
}

/** Why the sign-in did not work, with the next step. */
export function signInProblem(error: unknown): string {
  return connectorErrorText(
    error,
    "Could not reach the computer to finish the sign-in. Check that it is on, then try again.",
  );
}
