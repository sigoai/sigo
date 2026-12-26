import { DESKTOP_PROTOCOL } from "@sigo/accounts/contract";
import {
  completeConnectorOAuth,
  parseOAuthCallbackFragment,
  startConnectorOAuth,
  type CompleteConnectorOAuthRequest,
  type CompleteConnectorOAuthResponse,
  type StartConnectorOAuthResponse,
} from "@sigo/connectors/client";
import { connectorErrorText } from "@sigo/connectors/headless";
import type { DaemonRpcClient } from "@sigo/daemon-protocol";
import { z } from "zod";

import { leaveApp, pageOrigin } from "../account/page-location.ts";

// The browser half of a sign-in to a connector (ADR-0107). The page of the service opens in a tab
// beside this one, or in the system browser from Desktop, while the dialog waits. The account
// service sends the browser to `/oauth/callback`, which gives the answer to the waiting tab. Where
// the browser refuses a second tab, the page opens in this one, and the callback ends the sign-in.

const PENDING_SIGN_IN_KEY = "sigo:connector-sign-in";
const ANSWER_CHANNEL = "sigo:connector-sign-in";

const connectorSignInSchema = z.object({
  /** Service that this computer is reached through. */
  service: z.string().optional(),
  environmentId: z.string().min(1),
  /** The Bot that may use the connection. Absent when it is only signed in again. */
  botId: z.string().min(1).optional(),
  connectorId: z.string().min(1),
  /** Name of the connector, for the page that the browser comes back to. */
  name: z.string().min(1),
  /** The connection to sign in again. */
  reconnectConnectionId: z.string().min(1).optional(),
});
export type ConnectorSignIn = z.infer<typeof connectorSignInSchema>;

const pendingSignInSchema = connectorSignInSchema.extend({ state: z.string().min(1) });

/** Asks the computer for the sign-in page of the connector. */
export function requestSignInPage(
  rpc: DaemonRpcClient,
  signIn: ConnectorSignIn,
  host: boolean,
): Promise<StartConnectorOAuthResponse> {
  return startConnectorOAuth(rpc, {
    connectorId: signIn.connectorId,
    returnTo: host ? `${DESKTOP_PROTOCOL}://oauth/callback` : `${pageOrigin()}/oauth/callback`,
    ...(signIn.botId !== undefined && { botId: signIn.botId }),
    ...(signIn.reconnectConnectionId !== undefined && {
      reconnectConnectionId: signIn.reconnectConnectionId,
    }),
  });
}

/** Goes to the sign-in page in this tab. The callback page ends the sign-in. */
export function leaveForSignIn(
  signIn: ConnectorSignIn,
  { state, authorizeUrl }: StartConnectorOAuthResponse,
): void {
  sessionStorage.setItem(PENDING_SIGN_IN_KEY, JSON.stringify({ ...signIn, state }));
  leaveApp(authorizeUrl);
}

/** What came back from the browser, and the sign-in of this tab that it answers. */
export interface ReturnedSignIn {
  readonly signIn: ConnectorSignIn;
  complete(rpc: DaemonRpcClient): Promise<CompleteConnectorOAuthResponse>;
}

/**
 * Reads the answer in `fragment`. It counts only for the sign-in that this tab left for: anybody can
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

export type SignInAnswer = CompleteConnectorOAuthRequest;

/** The sign-ins that this page waits for, by the `state` that only it and the computer know. */
const waiting = new Map<string, (answer: SignInAnswer) => void>();

const messageSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("answer"), fragment: z.string() }),
  z.object({ kind: z.literal("taken"), state: z.string() }),
]);
type ChannelMessage = z.infer<typeof messageSchema>;

/** Waits for the answer to one sign-in. Returns what stops the wait. */
export function awaitSignInAnswer(
  state: string,
  onAnswer: (answer: SignInAnswer) => void,
): () => void {
  const channel = new BroadcastChannel(ANSWER_CHANNEL);
  const stop = () => {
    waiting.delete(state);
    channel.close();
  };
  waiting.set(state, (answer) => {
    stop();
    onAnswer(answer);
  });
  channel.addEventListener("message", ({ data }: MessageEvent<unknown>) => {
    const message = messageSchema.safeParse(data).data;
    if (message?.kind !== "answer") return;
    if (parseOAuthCallbackFragment(message.fragment)?.state !== state) return;
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a BroadcastChannel reaches only this origin and has no such argument
    channel.postMessage({ kind: "taken", state } satisfies ChannelMessage);
    deliverSignInAnswer(message.fragment);
  });
  return stop;
}

/** Hands an answer to the sign-in of this page that it belongs to, if there is one. */
export function deliverSignInAnswer(fragment: string): void {
  const answer = parseOAuthCallbackFragment(fragment);
  if (answer) waiting.get(answer.state)?.(answer);
}

/** Offers an answer to the other tabs. `onTaken` runs when one of them waited for it. */
export function offerSignInAnswer(fragment: string, onTaken: () => void): () => void {
  const state = parseOAuthCallbackFragment(fragment)?.state;
  if (state === undefined) return () => undefined;
  const channel = new BroadcastChannel(ANSWER_CHANNEL);
  channel.addEventListener("message", ({ data }: MessageEvent<unknown>) => {
    const message = messageSchema.safeParse(data).data;
    if (message?.kind === "taken" && message.state === state) onTaken();
  });
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a BroadcastChannel reaches only this origin and has no such argument
  channel.postMessage({ kind: "answer", fragment } satisfies ChannelMessage);
  return () => channel.close();
}

/** Why the sign-in did not work, with the next step. */
export function signInProblem(error: unknown): string {
  return connectorErrorText(
    error,
    "Could not reach the computer to finish the sign-in. Check that it is on, then try again.",
  );
}
