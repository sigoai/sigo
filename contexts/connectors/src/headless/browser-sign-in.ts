import { DOMAIN_CODES, isDaemonRpcError, type DaemonRpcClient } from "@sigo/daemon-protocol";
import { useEffect, useRef, useState } from "react";

import {
  addMcpServer,
  startConnectorOAuth,
  type CompleteConnectorOAuthRequest,
  type ConnectionView,
  type StartConnectorOAuthResponse,
} from "../client.ts";
import { ChangeUnconfirmed, completeSignIn } from "./lost-replies.ts";
import { connectorErrorText } from "./words.ts";

// Signing in on the page of the service (ADR-0110). Each app brings its own way to show the page and
// to get the answer that the account service sends back.

interface SignInFor {
  /** The Bot that may use the connection. Absent when it is only signed in again. */
  readonly botId?: string | undefined;
}

/** What somebody signs in to: a service of the catalog, or a server by its address. */
export type BrowserSignInRequest = SignInFor &
  (
    | {
        readonly connectorId: string;
        /** The connection to sign in again. */
        readonly reconnectConnectionId?: string | undefined;
      }
    | { readonly serverUrl: string }
  );

export type SignInAnswer = CompleteConnectorOAuthRequest;

/** Shows one sign-in page. */
export interface SignInWindow {
  readonly show: (page: StartConnectorOAuthResponse) => void;
  /** Nothing will be shown in it. */
  readonly close?: (() => void) | undefined;
  /** The app itself leaves for the page, so nobody here waits for the answer. */
  readonly leaves?: boolean | undefined;
}

/** The browser as an app reaches it. */
export interface SignInBrowser<S extends BrowserSignInRequest> {
  /** Where the account service sends the browser after the page of the service. */
  readonly returnTo: string;
  /** Runs while a press is handled, before the address of the page is known. */
  readonly open: (signIn: S) => SignInWindow;
  /** Shows a page that was shown before. */
  readonly reopen: (page: StartConnectorOAuthResponse) => void;
  /** Waits for the answer with this `state`. Returns what stops the wait. */
  readonly awaitAnswer: (state: string, onAnswer: (answer: SignInAnswer) => void) => () => void;
}

export type RequestedSignIn =
  | { readonly kind: "page"; readonly page: StartConnectorOAuthResponse }
  /** The server asks for no sign-in, so there is nothing to wait for. */
  | { readonly kind: "connected"; readonly connection: ConnectionView };

/** Asks the computer for the sign-in page of the connector. */
export async function requestSignIn(
  rpc: DaemonRpcClient,
  signIn: BrowserSignInRequest,
  returnTo: string,
): Promise<RequestedSignIn> {
  const { botId } = signIn;
  if ("serverUrl" in signIn) {
    const answer = await addMcpServer(rpc, {
      serverUrl: signIn.serverUrl,
      signIn: { method: "discover", returnTo },
      ...(botId !== undefined && { botId }),
    });
    return answer.outcome === "sign_in"
      ? { kind: "page", page: answer.signIn }
      : { kind: "connected", connection: answer.connection };
  }
  const { connectorId, reconnectConnectionId } = signIn;
  const page = await startConnectorOAuth(rpc, {
    connectorId,
    returnTo,
    ...(botId !== undefined && { botId }),
    ...(reconnectConnectionId !== undefined && { reconnectConnectionId }),
  });
  return { kind: "page", page };
}

/** Why a sign-in ended without a connection. Nothing was changed, unless it is `unsure`. */
export type SignInProblem =
  | { readonly kind: "cancelled" }
  /** The service refused; `code` is its own word for it. */
  | { readonly kind: "refused"; readonly code: string }
  /** The Host daemon explains it. */
  | { readonly kind: "explained"; readonly text: string }
  /** The service has no sign-in page that Sigo could use. */
  | { readonly kind: "unsupported"; readonly text: string }
  /** An added server takes a token and does not say how to get one. */
  | { readonly kind: "needsToken"; readonly text: string }
  /** `unsure`: the computer got the answer of the service, and its own reply got lost. */
  | { readonly kind: "offline"; readonly unsure?: boolean };

export type BrowserSignInPhase =
  | { readonly kind: "starting" }
  /** `long`: nothing has come back for a while. */
  | { readonly kind: "waiting"; readonly long: boolean }
  | { readonly kind: "saving" }
  | { readonly kind: "ended"; readonly problem: SignInProblem };

export interface BrowserSignIn<S extends BrowserSignInRequest> {
  readonly phase: BrowserSignInPhase;
  /** Call it while a press is handled, or the browser refuses the tab. */
  readonly start: (signIn: S) => void;
  /** Goes on with a page that the computer has named already. */
  readonly follow: (signIn: S, page: StartConnectorOAuthResponse) => void;
  /** Opens the page again, or starts over once the sign-in has run out. */
  readonly reopen: () => void;
  /** Stops waiting. An answer that comes later belongs to nothing. */
  readonly stop: () => void;
}

/** After this the dialog says that nothing has come back yet. */
const LONG_WAIT_MS = 60_000;

const STARTING: BrowserSignInPhase = { kind: "starting" };

interface Attempt<S> {
  readonly signIn: S;
  page?: StartConnectorOAuthResponse;
  /** Set when the attempt no longer speaks for the dialog. */
  over: boolean;
  release: () => void;
}

export function useBrowserSignIn<S extends BrowserSignInRequest>({
  rpc,
  browser,
  onConnected,
}: {
  readonly rpc: DaemonRpcClient;
  readonly browser: SignInBrowser<S>;
  /** `seen` is false when nobody waits any more; the connection is there all the same. */
  readonly onConnected: (connection: ConnectionView, seen: boolean) => void;
}): BrowserSignIn<S> {
  const [phase, setPhase] = useState<BrowserSignInPhase>(STARTING);
  const current = useRef<Attempt<S> | undefined>(undefined);

  function stop() {
    if (!current.current) return;
    current.current.over = true;
    current.current.release();
    current.current = undefined;
  }

  useEffect(
    () => () => {
      if (!current.current) return;
      current.current.over = true;
      current.current.release();
    },
    [],
  );

  function end(attempt: Attempt<S>, problem: SignInProblem) {
    if (attempt.over) return;
    attempt.release();
    setPhase({ kind: "ended", problem });
  }

  function finish(attempt: Attempt<S>, answer: SignInAnswer) {
    attempt.release();
    if (!attempt.over) setPhase({ kind: "saving" });
    // The computer hears of a refusal too, so that it stops waiting.
    completeSignIn(rpc, attempt.signIn, answer).then(
      (connection) => onConnected(connection, !attempt.over),
      (error: unknown) => end(attempt, problemOf(error, answer.error)),
    );
  }

  function wait(attempt: Attempt<S>, page: StartConnectorOAuthResponse) {
    attempt.page = page;
    const stopWaiting = browser.awaitAnswer(page.state, (answer) => finish(attempt, answer));
    const timer = setTimeout(() => setPhase({ kind: "waiting", long: true }), LONG_WAIT_MS);
    attempt.release = () => {
      clearTimeout(timer);
      stopWaiting();
    };
    setPhase({ kind: "waiting", long: false });
  }

  function begin(signIn: S): Attempt<S> {
    stop();
    const attempt: Attempt<S> = { signIn, over: false, release: () => undefined };
    current.current = attempt;
    setPhase(STARTING);
    return attempt;
  }

  function showPage(attempt: Attempt<S>, page: StartConnectorOAuthResponse, window: SignInWindow) {
    if (attempt.over) {
      window.close?.();
      return;
    }
    if (!window.leaves) wait(attempt, page);
    window.show(page);
  }

  function start(signIn: S) {
    const attempt = begin(signIn);
    const window = browser.open(signIn);
    requestSignIn(rpc, signIn, browser.returnTo).then(
      (requested) => {
        if (requested.kind === "page") {
          showPage(attempt, requested.page, window);
          return;
        }
        window.close?.();
        onConnected(requested.connection, !attempt.over);
      },
      (error: unknown) => {
        window.close?.();
        end(attempt, problemOf(error, undefined));
      },
    );
  }

  function follow(signIn: S, page: StartConnectorOAuthResponse) {
    showPage(begin(signIn), page, browser.open(signIn));
  }

  function reopen() {
    const attempt = current.current;
    if (!attempt) return;
    const { page } = attempt;
    if (!page || phase.kind !== "waiting" || Date.now() >= page.expiresAt) start(attempt.signIn);
    else browser.reopen(page);
  }

  return { phase, start, follow, reopen, stop };
}

/** What the Host daemon explains about a server whose sign-in is tried again. */
const ADDING: ReadonlySet<string> = new Set([
  DOMAIN_CODES.SERVER_UNREACHABLE,
  DOMAIN_CODES.NOT_MCP_SERVER,
  DOMAIN_CODES.LIMIT_EXCEEDED,
]);

function problemOf(error: unknown, refusal: string | undefined): SignInProblem {
  // The service said no, whether the computer has heard of it or not.
  if (refusal === "access_denied") return { kind: "cancelled" };
  if (refusal !== undefined) return { kind: "refused", code: refusal };
  if (error instanceof ChangeUnconfirmed) return { kind: "offline", unsure: true };
  if (!isDaemonRpcError(error)) return { kind: "offline" };
  if (error.domainCode === DOMAIN_CODES.TOKEN_REQUIRED)
    return { kind: "needsToken", text: error.rpcMessage };
  const text =
    connectorErrorText(error, "") || (ADDING.has(error.domainCode) ? error.rpcMessage : "");
  if (!text) return { kind: "offline" };
  return {
    kind: error.domainCode === DOMAIN_CODES.UNSUPPORTED ? "unsupported" : "explained",
    text,
  };
}
