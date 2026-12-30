import type { BotDecisionCardView } from "@sigo/bots/contract";
import { listConnectors } from "@sigo/connectors/client";
import {
  ChangeUnconfirmed,
  atStart,
  listBotConnections,
  proposalConnection,
  useBotConnectors,
  useBrowserSignIn,
  type BrowserSignInPhase,
  type BrowserSignInRequest,
  type SignInProblem,
} from "@sigo/connectors/headless";
import { useRef, useState, type ReactElement } from "react";

import { useNetworkReconnect } from "../../app-signals.ts";
import { relayConnectionFor } from "../../environment/relay.ts";
import { useSheet } from "../../ui/index.ts";
import { ConnectorCard, type ConnectorCardState } from "./connector-card.tsx";
import { ConnectorsSheet } from "./connectors-sheet.tsx";
import { signInRequestOf, SYSTEM_BROWSER, type SignInRow } from "./sign-in-browser.ts";
import type { ConnectorsStart } from "./use-connectors-flow.ts";

type ConnectorCardView = Extract<BotDecisionCardView, { kind: "connector" }>;

/** What this phone does for one card. The others stay as they are. */
interface Attempt {
  readonly cardId: string;
  readonly stage: "asking" | "browser" | "done" | "failed";
  readonly problem?: string;
  /** What is signed in to in the browser. */
  readonly row?: SignInRow;
}

export interface ConnectorCards {
  readonly render: (
    card: ConnectorCardView,
    shown: {
      readonly answering: boolean;
      readonly onNotNow: () => void;
    },
  ) => ReactElement;
  /** Where a code or a token is entered. It belongs beside the conversation, not in it. */
  readonly sheet: ReactElement;
}

/**
 * The cards of a Bot that waits for a connector. A sign-in belongs to the conversation and not to its card, which goes
 * away when somebody scrolls.
 */
export function useConnectorCards({
  service,
  environmentId,
  bot,
  computerName,
  online,
  live,
}: {
  readonly service: URL;
  readonly environmentId: string;
  readonly bot: { readonly id: string; readonly name: string };
  readonly computerName: string;
  /** Whether the account says that the computer can answer. */
  readonly online: boolean;
  /** The computer can be asked now. */
  readonly live: boolean;
}): ConnectorCards {
  const relay = relayConnectionFor(service, environmentId);
  const sheet = useSheet();
  const phoneOnline = useNetworkReconnect().online;
  const unreachable = !phoneOnline ? "no_connection" : online ? undefined : "computer_offline";
  const [start, setStart] = useState<ConnectorsStart>();
  // Pressing a card asks the computer itself; the sheet has the list behind its page.
  const api = useBotConnectors(
    relay.id,
    relay.rpc,
    bot.id,
    start !== undefined && unreachable === undefined,
  );
  const [attempt, setAttempt] = useState<Attempt>();
  /** An answer to an attempt that was left opens nothing. */
  const latest = useRef(0);
  const place = { botName: bot.name, computerName };

  const browser = useBrowserSignIn<BrowserSignInRequest>({
    rpc: relay.rpc,
    browser: SYSTEM_BROWSER,
    onConnected(connection, seen) {
      void api.refresh();
      if (!seen) return;
      if (connection.status === "active") {
        setAttempt((now) => now && { cardId: now.cardId, stage: "done" });
        return;
      }
      setAttempt(undefined);
      openSheet({ name: "review", connection });
    },
  });

  function openSheet(next: ConnectorsStart) {
    setStart(next);
    void sheet.present().then(() => setStart(undefined));
  }

  function leave() {
    latest.current += 1;
    browser.stop();
    setAttempt(undefined);
  }

  /** Runs a call for a card, which says so when the computer did not answer. Undefined once it was left. */
  async function ask<T>(cardId: string, call: () => Promise<T>): Promise<T | undefined> {
    leave();
    const mine = latest.current;
    setAttempt({ cardId, stage: "asking" });
    try {
      const answer = await call();
      return latest.current === mine ? answer : undefined;
    } catch (error) {
      if (latest.current !== mine) return undefined;
      const problem = noAnswer(computerName, error instanceof ChangeUnconfirmed);
      setAttempt({ cardId, stage: "failed", problem });
      return undefined;
    }
  }

  async function turnOn({ id: cardId, payload: { connectionId } }: ConnectorCardView) {
    if (connectionId === undefined) return;
    const on = await ask(cardId, () =>
      api.setGrant.mutateAsync({ connectionId, level: "write" }).then(() => true),
    );
    if (on) setAttempt({ cardId, stage: "done" });
  }

  async function reconnect({ id: cardId, payload }: ConnectorCardView) {
    const data = await ask(cardId, () => listConnectors(relay.rpc, {}));
    if (!data) return;
    if (payload.proposalLevel && payload.ask === "connect" && !payload.connectionId) {
      const connectionId = proposalConnection(data, payload.connectorId);
      if (connectionId) {
        const level = payload.proposalLevel;
        const on = await ask(cardId, () =>
          api.setGrant.mutateAsync({ connectionId, level }).then(() => true),
        );
        if (on) setAttempt({ cardId, stage: "done" });
        return;
      }
      const entry = data.catalog.find(({ id }) => id === payload.connectorId);
      if (entry) {
        signIn(cardId, { entry, name: entry.name });
        return;
      }
    }
    const row = listBotConnections(data, bot.id).find(
      ({ connection }) => connection.id === payload.connectionId,
    );
    if (row) signIn(cardId, row);
    else
      setAttempt({
        cardId,
        stage: "failed",
        problem: `This sign-in is not on ${computerName} any more.`,
      });
  }

  function signIn(cardId: string, row: SignInRow) {
    const request = signInRequestOf(row, bot.id);
    if (request) {
      setAttempt({ cardId, stage: "browser", row });
      browser.start(request);
      return;
    }
    setAttempt(undefined);
    openSheet({ name: row.entry?.signIn[0] === "device_code" ? "code" : "token", row });
  }

  return {
    render: (card, { answering, onNotNow }) => (
      <ConnectorCard
        key={card.id}
        payload={card.payload}
        place={place}
        state={
          attempt?.cardId === card.id
            ? stateOf(attempt, browser.phase, computerName)
            : { kind: "open" }
        }
        disabled={!live || answering}
        testID={`connector-card-${card.id}`}
        onStart={() => void (card.payload.ask === "turn_on" ? turnOn(card) : reconnect(card))}
        onUseToken={() => {
          const row = attempt?.row;
          leave();
          if (row) openSheet({ name: "token", row });
        }}
        onReopen={browser.reopen}
        onCancel={leave}
        onNotNow={() => {
          leave();
          onNotNow();
        }}
      />
    ),
    sheet: (
      <ConnectorsSheet
        controller={sheet}
        api={api}
        relay={relay}
        bot={bot}
        computerName={computerName}
        unreachable={unreachable}
        start={start}
      />
    ),
  };
}

function stateOf(
  { stage, problem, row }: Attempt,
  phase: BrowserSignInPhase,
  computerName: string,
): ConnectorCardState {
  switch (stage) {
    case "asking":
      return { kind: "open", busy: true };
    case "failed":
      return { kind: "open", problem };
    case "done":
      return { kind: "done" };
    case "browser":
      return phase.kind === "ended"
        ? {
            kind: "open",
            problem: problemText(phase.problem, computerName),
            withToken: row !== undefined && takesToken(phase.problem, row),
          }
        : { kind: "signingIn", starting: phase.kind === "starting" || phase.kind === "saving" };
  }
}

/** Whether a token gets further where the page of the service did not. */
function takesToken({ kind }: SignInProblem, { entry }: SignInRow): boolean {
  if (kind === "needsToken") return true;
  return kind === "unsupported" && (!entry || entry.signIn.includes("token"));
}

function problemText(problem: SignInProblem, computerName: string): string {
  switch (problem.kind) {
    case "cancelled":
    case "refused":
      return "Not signed in. Nothing was changed.";
    case "explained":
    case "unsupported":
    case "needsToken":
      return problem.text;
    case "offline":
      return noAnswer(computerName, problem.unsure);
  }
}

/** Both ways that a card asks for can be tried again without harm. */
function noAnswer(computerName: string, unsure = false): string {
  return `${atStart(computerName)} did not answer${unsure ? ", so it may be done already. You can try again." : ". Nothing was changed."}`;
}
