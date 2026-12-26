import { DESKTOP_PROTOCOL } from "@sigo/accounts/contract";
import {
  addMcpServer,
  completeConnectorOAuth,
  parseOAuthCallbackFragment,
  startConnectorOAuth,
  type AddMcpServerResponse,
  type CompleteConnectorOAuthResponse,
  type ConnectionView,
} from "@sigo/connectors/client";
import { connectorErrorText } from "@sigo/connectors/headless";
import type { DaemonRpcClient } from "@sigo/daemon-protocol";
import { z } from "zod";

import { leaveApp, pageOrigin } from "../account/page-location.ts";

// The browser half of a sign-in to a connector (ADR-0107). The page of the service opens in this
// tab, or in the system browser from Desktop, and the account service sends the browser back here.

const PENDING_SIGN_IN_KEY = "sigo:connector-sign-in";

const signInOriginSchema = z.object({
  /** Service that this computer is reached through. */
  service: z.string().optional(),
  environmentId: z.string().min(1),
  botId: z.string().min(1),
  /** Name of the connector, for the page that the browser comes back to. */
  name: z.string().min(1),
});
const catalogSignInSchema = signInOriginSchema.extend({
  connectorId: z.string().min(1),
  /** The connection to sign in again. */
  reconnectConnectionId: z.string().min(1).optional(),
});
/** A server that is added by its address. */
const serverSignInSchema = signInOriginSchema.extend({ serverUrl: z.string().min(1) });
const connectorSignInSchema = z.union([catalogSignInSchema, serverSignInSchema]);
export type CatalogSignIn = z.infer<typeof catalogSignInSchema>;
export type ServerSignIn = z.infer<typeof serverSignInSchema>;
export type ConnectorSignIn = z.infer<typeof connectorSignInSchema>;

const pendingSignInSchema = connectorSignInSchema.and(z.object({ state: z.string().min(1) }));

/** Opens the sign-in page of a catalog service. Rejects when the Host daemon cannot start one. */
export async function beginConnectorSignIn(
  rpc: DaemonRpcClient,
  signIn: CatalogSignIn,
  host: boolean,
): Promise<void> {
  const started = await startConnectorOAuth(rpc, {
    connectorId: signIn.connectorId,
    botId: signIn.botId,
    returnTo: returnAddress(host),
    ...(signIn.reconnectConnectionId !== undefined && {
      reconnectConnectionId: signIn.reconnectConnectionId,
    }),
  });
  leaveForSignIn(signIn, started);
}

/** Adds a server that says itself how to sign in, and opens its page when it has one. */
export async function addServerOrSignIn(
  rpc: DaemonRpcClient,
  signIn: ServerSignIn,
  host: boolean,
): Promise<AddMcpServerResponse> {
  const answer = await addMcpServer(rpc, {
    serverUrl: signIn.serverUrl,
    botId: signIn.botId,
    signIn: { method: "discover", returnTo: returnAddress(host) },
  });
  if (answer.outcome === "sign_in") leaveForSignIn(signIn, answer.signIn);
  return answer;
}

/** Starts a sign-in again, whichever kind it was. */
export async function retrySignIn(
  rpc: DaemonRpcClient,
  signIn: ConnectorSignIn,
  host: boolean,
): Promise<AddMcpServerResponse | undefined> {
  if ("serverUrl" in signIn) return addServerOrSignIn(rpc, signIn, host);
  await beginConnectorSignIn(rpc, signIn, host);
  return undefined;
}

function returnAddress(host: boolean): string {
  return host ? `${DESKTOP_PROTOCOL}://oauth/callback` : `${pageOrigin()}/oauth/callback`;
}

function leaveForSignIn(
  signIn: ConnectorSignIn,
  { state, authorizeUrl }: { readonly state: string; readonly authorizeUrl: string },
): void {
  sessionStorage.setItem(PENDING_SIGN_IN_KEY, JSON.stringify({ ...signIn, state }));
  leaveApp(authorizeUrl);
}

/** The next step after a sign-in worked. */
export function signedInText({ displayName, status }: ConnectionView): string {
  return status === "unreviewed"
    ? `Signed in to ${displayName}. Review its tools in Connectors.`
    : `Connected ${displayName}`;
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
