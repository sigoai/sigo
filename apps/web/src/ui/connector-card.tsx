import type { SettledLine } from "@sigo/bots/contract";
import { useState } from "react";

import { ConnectorMark } from "./connector-mark.tsx";
import {
  CardActions,
  CardButton,
  CardFooter,
  CardHeader,
  CardProblem,
  CardText,
  CardTitle,
  CardWaits,
  DecisionCardSurface,
  SettledLineButton,
} from "./decision-card-parts.tsx";

export type ConnectorCardState =
  | {
      readonly state: "open";
      /** What the main button does. */
      readonly action: string;
      /** Why the last try changed nothing. */
      readonly problem?: string | undefined;
    }
  /** Something outside this card has to happen next, such as a sign-in in the browser. */
  | {
      readonly state: "waiting";
      readonly text: string;
      /** `Open Linear again`. Absent when nothing can be done but wait. */
      readonly again?: string | undefined;
      readonly quiet: "Cancel" | "Not now";
    }
  | { readonly state: "settled"; readonly line: SettledLine };

export interface ConnectorCardProps {
  readonly title: string;
  readonly text: string;
  readonly service: string;
  /** The `mark` of the catalog entry. */
  readonly mark: string | undefined;
  readonly when: string;
  readonly state: ConnectorCardState;
  /** The answer is on its way. */
  readonly pending?: boolean | undefined;
  readonly onAct: () => void;
  readonly onQuiet: () => void;
}

/**
 * A Bot needs a service: sign in again, connect it, or turn it on for the Bot (BotDecisionCard board,
 * decision 0218). The computer settles it once the service works. No key presses its buttons: they
 * open another program, or widen what a Bot may do.
 */
export function ConnectorCard({
  title,
  text,
  service,
  mark,
  when,
  state,
  pending = false,
  onAct,
  onQuiet,
}: ConnectorCardProps) {
  const [expanded, setExpanded] = useState(false);
  const settled = state.state === "settled" ? state.line : undefined;
  const act = state.state === "open" ? state.action : undefined;
  const again = state.state === "waiting" ? state.again : undefined;

  // It waits at the bottom of the conversation; its line opens in the text.
  const place = settled ? "chat" : "bottom";
  const card = (
    <DecisionCardSurface
      place={place}
      aria-label={title}
      data-slot="connector-card"
      data-state={state.state}
      tabIndex={-1}
    >
      <CardHeader
        place={{ kind: place }}
        mark={<ConnectorMark mark={mark} className="size-3.5" />}
        what={service}
        waiting={when}
      />
      <CardTitle>{title}</CardTitle>
      <CardText>{text}</CardText>
      {state.state === "waiting" && <CardWaits>{state.text}</CardWaits>}
      {state.state === "open" && state.problem !== undefined && (
        <CardProblem>{state.problem}</CardProblem>
      )}
      {!settled && (
        <CardFooter>
          <CardActions>
            <CardButton tone="second" disabled={pending} onClick={onQuiet}>
              {state.state === "waiting" ? state.quiet : "Not now"}
            </CardButton>
            {act !== undefined && (
              <CardButton tone="main" disabled={pending} onClick={onAct}>
                {act}
              </CardButton>
            )}
            {again !== undefined && (
              <CardButton tone="second" disabled={pending} onClick={onAct}>
                {again}
              </CardButton>
            )}
          </CardActions>
        </CardFooter>
      )}
    </DecisionCardSurface>
  );

  if (!settled) return card;
  return (
    <div data-slot="connector-card-line" className="flex w-full max-w-170 flex-col gap-2">
      <SettledLineButton
        line={settled}
        title={title}
        expanded={expanded}
        onToggle={() => setExpanded((open) => !open)}
      />
      {expanded && card}
    </div>
  );
}
