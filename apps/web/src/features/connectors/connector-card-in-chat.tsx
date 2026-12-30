import { connectorCardText, decisionCardLine, type BotDecisionCardView } from "@sigo/bots/contract";
import { listConnectors } from "@sigo/connectors/client";
import {
  atStart,
  ChangeUnconfirmed,
  listConnectionRows,
  proposalConnection,
  type SignInProblem,
} from "@sigo/connectors/headless";
import { useState } from "react";

import { ConnectorCard, type ConnectorCardState } from "../../ui/index.ts";
import { useBotConnectors } from "./connectors-api.ts";
import { ConnectorDialog } from "./dialog/connector-dialog.tsx";
import { useConnectorDialog, type ConnectorDialogFlow } from "./dialog/use-connector-dialog.ts";
import { useComputerFacts } from "./use-computer-facts.ts";

const ACTIONS = { reconnect: "Reconnect", connect: "Connect", turn_on: "Turn on" } as const;

/**
 * The card of a turn that waits for a connection. It signs in or turns on as the rows of Connectors do,
 * and the computer settles it when it sees the result. Waiting for the browser happens in the card;
 * a code, a token or an address needs the dialog.
 */
export function ConnectorCardInChat({
  environmentId,
  bot,
  card,
  when,
  currentDeviceLabel,
  pending,
  onNotNow,
}: {
  readonly environmentId: string;
  readonly bot: { readonly id: string; readonly name: string };
  readonly card: Extract<BotDecisionCardView, { kind: "connector" }>;
  readonly when: string;
  readonly currentDeviceLabel: string;
  readonly pending: boolean;
  readonly onNotNow: () => void;
}) {
  const { payload } = card;
  const api = useBotConnectors(environmentId, bot.id, card.status === "pending");
  const { computerName } = useComputerFacts(environmentId);
  /** It works, and the computer has not settled the card yet. */
  const [made, setMade] = useState(false);
  const [problem, setProblem] = useState<string>();
  const dialog = useConnectorDialog({ api, bot, computerName, onMade: () => setMade(true) });

  const entry = api.data?.catalog.find(({ id }) => id === payload.connectorId);
  const line = decisionCardLine(card, when, currentDeviceLabel);

  async function begin() {
    setProblem(undefined);
    if (!api.data) {
      setProblem(noAnswer(computerName));
      void api.refresh();
      return;
    }
    let { connectionId } = payload;
    if (payload.proposalLevel) {
      try {
        const current = await listConnectors(api.rpc, {});
        connectionId = proposalConnection(current, payload.connectorId);
      } catch {
        setProblem(noAnswer(computerName));
        return;
      }
    }
    if ((payload.ask === "turn_on" || payload.proposalLevel) && connectionId !== undefined) {
      api.setGrant.mutate(
        { connectionId, level: payload.proposalLevel ?? "write" },
        {
          onSuccess: () => setMade(true),
          onError: (error) =>
            setProblem(noAnswer(computerName, error instanceof ChangeUnconfirmed)),
        },
      );
      return;
    }
    const row = listConnectionRows(api.data).find((item) => item.connection.id === connectionId);
    if (entry) dialog.signIn({ entry, reconnect: row });
    else if (row) dialog.reconnect(row);
    // It was disconnected a moment ago. The computer takes the card back.
    else setProblem(`${payload.service} was disconnected.`);
  }

  const inBrowser = browserState(dialog, payload.service, computerName);
  let state: ConnectorCardState;
  if (line) state = { state: "settled", line };
  else if (made)
    state = {
      state: "waiting",
      text: payload.proposalLevel
        ? "Connected."
        : `${payload.service} works. ${bot.name} goes on\u2026`,
      quiet: "Not now",
    };
  else state = inBrowser ?? { state: "open", action: ACTIONS[payload.ask], problem };

  return (
    <>
      <ConnectorCard
        title={payload.title}
        text={connectorCardText(payload, bot.name, computerName)}
        service={payload.service}
        mark={entry?.mark}
        when={when}
        state={state}
        pending={pending || api.setGrant.isPending || dialog.browser.phase.kind === "saving"}
        onAct={inBrowser ? dialog.browser.reopen : begin}
        onQuiet={() => {
          const waits = state.state === "waiting" && state.quiet === "Cancel";
          if (inBrowser) dialog.close();
          if (!waits) onNotNow();
        }}
      />
      <ConnectorDialog flow={dialog} hidden={inBrowser !== undefined} />
    </>
  );
}

/** The sign-in in the browser as the card shows it. Undefined when the card does not show one. */
function browserState(
  { step, browser }: ConnectorDialogFlow,
  service: string,
  computerName: string,
): Exclude<ConnectorCardState, { state: "settled" }> | undefined {
  if (step?.name !== "browser") return undefined;
  const { phase } = browser;
  switch (phase.kind) {
    case "starting":
    case "waiting":
      return {
        state: "waiting",
        text: `Waiting for ${service}\u2026 Finish the sign-in in your browser.`,
        again: `Open ${service} again`,
        quiet: "Cancel",
      };
    case "saving":
      return { state: "waiting", text: "Saving the sign-in\u2026", quiet: "Cancel" };
    case "ended":
      // The dialog offers another way to sign in.
      if (phase.problem.kind === "unsupported" && step.withToken) return undefined;
      return {
        state: "open",
        action: "Try again",
        problem: notSignedIn(phase.problem, computerName),
      };
  }
}

function notSignedIn(problem: SignInProblem, computerName: string): string {
  if ("text" in problem) return problem.text;
  return problem.kind === "offline"
    ? noAnswer(computerName, problem.unsure)
    : "Not signed in. Nothing was changed.";
}

function noAnswer(computerName: string, unsure = false): string {
  return `${atStart(computerName)} did not answer${unsure ? ", so it may be done already. You can try again." : ". Nothing was changed."}`;
}
