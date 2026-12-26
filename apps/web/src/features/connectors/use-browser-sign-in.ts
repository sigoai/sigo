import { completeConnectorOAuth } from "@sigo/connectors/client";
import type { ConnectionView, StartConnectorOAuthResponse } from "@sigo/connectors/contract";
import { connectorErrorText } from "@sigo/connectors/headless";
import { DOMAIN_CODES, isDaemonRpcError, type DaemonRpcClient } from "@sigo/daemon-protocol";
import { useEffect, useRef, useState } from "react";

import { leaveApp, openBeside, openTab, type OpenedTab } from "../account/page-location.ts";
import {
  awaitSignInAnswer,
  leaveForSignIn,
  requestSignIn,
  type ConnectorSignIn,
  type SignInAnswer,
} from "./connector-sign-in.ts";

/** Why a sign-in ended without a connection. Nothing was changed in any of these cases. */
export type SignInProblem =
  | { readonly kind: "cancelled" }
  /** The service refused; `code` is its own word for it. */
  | { readonly kind: "refused"; readonly code: string }
  /** The Host daemon explains it. */
  | { readonly kind: "explained"; readonly text: string }
  /** The service has no sign-in page that Sigo could use. */
  | { readonly kind: "unsupported"; readonly text: string }
  | { readonly kind: "offline" };

export type BrowserSignInPhase =
  | { readonly kind: "starting" }
  /** `long`: nothing has come back for a while. */
  | { readonly kind: "waiting"; readonly long: boolean }
  | { readonly kind: "saving" }
  | { readonly kind: "ended"; readonly problem: SignInProblem };

export interface BrowserSignIn {
  readonly phase: BrowserSignInPhase;
  /** Call it while a press is handled, or the browser refuses the tab. */
  readonly start: (signIn: ConnectorSignIn) => void;
  /** Goes on with a page that the computer has named already. */
  readonly follow: (signIn: ConnectorSignIn, page: StartConnectorOAuthResponse) => void;
  /** Opens the page again, or starts over once the sign-in has run out. */
  readonly reopen: () => void;
  /** Stops waiting. An answer that comes later belongs to nothing. */
  readonly stop: () => void;
}

/** After this the dialog says that nothing has come back yet. */
const LONG_WAIT_MS = 60_000;

const STARTING: BrowserSignInPhase = { kind: "starting" };

interface Attempt {
  readonly signIn: ConnectorSignIn;
  page?: StartConnectorOAuthResponse;
  /** Set when the attempt no longer speaks for the dialog. */
  over: boolean;
  release: () => void;
}

export function useBrowserSignIn({
  rpc,
  host,
  onConnected,
}: {
  readonly rpc: DaemonRpcClient;
  /** Desktop: the page opens in the system browser. */
  readonly host: boolean;
  /** `seen` is false when nobody waits any more; the connection is there all the same. */
  readonly onConnected: (connection: ConnectionView, seen: boolean) => void;
}): BrowserSignIn {
  const [phase, setPhase] = useState<BrowserSignInPhase>(STARTING);
  const current = useRef<Attempt | undefined>(undefined);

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

  function end(attempt: Attempt, problem: SignInProblem) {
    if (attempt.over) return;
    attempt.release();
    setPhase({ kind: "ended", problem });
  }

  function finish(attempt: Attempt, answer: SignInAnswer) {
    attempt.release();
    if (!attempt.over) setPhase({ kind: "saving" });
    // The computer hears of a refusal too, so that it stops waiting.
    completeConnectorOAuth(rpc, answer).then(
      ({ connection }) => onConnected(connection, !attempt.over),
      (error: unknown) => end(attempt, problemOf(error, answer.error)),
    );
  }

  function wait(attempt: Attempt, page: StartConnectorOAuthResponse) {
    attempt.page = page;
    const stopWaiting = awaitSignInAnswer(page.state, (answer) => finish(attempt, answer));
    const timer = setTimeout(() => setPhase({ kind: "waiting", long: true }), LONG_WAIT_MS);
    attempt.release = () => {
      clearTimeout(timer);
      stopWaiting();
    };
    setPhase({ kind: "waiting", long: false });
  }

  function begin(signIn: ConnectorSignIn): Attempt {
    stop();
    const attempt: Attempt = { signIn, over: false, release: () => undefined };
    current.current = attempt;
    setPhase(STARTING);
    return attempt;
  }

  function openPage(
    attempt: Attempt,
    page: StartConnectorOAuthResponse,
    tab: OpenedTab | undefined,
  ) {
    if (attempt.over) {
      tab?.close();
    } else if (host) {
      wait(attempt, page);
      leaveApp(page.authorizeUrl);
    } else if (tab) {
      wait(attempt, page);
      tab.go(page.authorizeUrl);
    } else {
      leaveForSignIn(attempt.signIn, page);
    }
  }

  const newTab = ({ name }: ConnectorSignIn) => (host ? undefined : openTab(`Opening ${name}…`));

  function start(signIn: ConnectorSignIn) {
    const attempt = begin(signIn);
    const tab = newTab(signIn);
    requestSignIn(rpc, signIn, host).then(
      (requested) => {
        if (requested.kind === "page") {
          openPage(attempt, requested.page, tab);
          return;
        }
        tab?.close();
        onConnected(requested.connection, !attempt.over);
      },
      (error: unknown) => {
        tab?.close();
        end(attempt, problemOf(error, undefined));
      },
    );
  }

  function follow(signIn: ConnectorSignIn, page: StartConnectorOAuthResponse) {
    openPage(begin(signIn), page, newTab(signIn));
  }

  function reopen() {
    const attempt = current.current;
    if (!attempt) return;
    const { page } = attempt;
    if (!page || phase.kind !== "waiting" || Date.now() >= page.expiresAt) start(attempt.signIn);
    else if (host) leaveApp(page.authorizeUrl);
    else openBeside(page.authorizeUrl);
  }

  return { phase, start, follow, reopen, stop };
}

/** What the Host daemon explains about a server whose sign-in is tried again. */
const ADDING: ReadonlySet<string> = new Set([
  DOMAIN_CODES.SERVER_UNREACHABLE,
  DOMAIN_CODES.NOT_MCP_SERVER,
  DOMAIN_CODES.TOKEN_REQUIRED,
  DOMAIN_CODES.LIMIT_EXCEEDED,
]);

function problemOf(error: unknown, refusal: string | undefined): SignInProblem {
  if (!isDaemonRpcError(error)) return { kind: "offline" };
  if (refusal === "access_denied") return { kind: "cancelled" };
  if (refusal !== undefined) return { kind: "refused", code: refusal };
  const text =
    connectorErrorText(error, "") || (ADDING.has(error.domainCode) ? error.rpcMessage : "");
  if (!text) return { kind: "offline" };
  return {
    kind: error.domainCode === DOMAIN_CODES.UNSUPPORTED ? "unsupported" : "explained",
    text,
  };
}
