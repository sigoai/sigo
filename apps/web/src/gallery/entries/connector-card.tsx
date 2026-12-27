import type { ComponentProps } from "react";

import { ConnectorCard, type ConnectorCardState } from "../../ui/index.ts";
import type { GalleryGroup } from "../entry.ts";
import { GalleryState } from "../gallery-frame.tsx";

// BotDecisionCard board, `kind` reconnect, connect and turnOn (decision 0218).

const noop = () => undefined;

type Card = Pick<
  ComponentProps<typeof ConnectorCard>,
  "title" | "text" | "service" | "mark" | "when"
>;

const CARDS = {
  reconnect: {
    title: "Linear needs you to sign in again",
    text: "The sign-in for Payments expired. Iris goes on by itself once you are back.",
    service: "Linear",
    mark: "linear",
    when: "2m",
  },
  connect: {
    title: "Connect Notion for Iris?",
    text: "Iris needs it to read the page you linked.",
    service: "Notion",
    mark: "notion",
    when: "1m",
  },
  turnOn: {
    title: "Turn on Notion for Iris?",
    text: "Iris needs it to read the page you linked. MacBook Pro is already signed in as Payments wiki.",
    service: "Notion",
    mark: "notion",
    when: "1m",
  },
} as const satisfies Record<string, Card>;

const ACTIONS = { reconnect: "Reconnect", connect: "Connect", turnOn: "Turn on" } as const;
const DONE = { reconnect: "Signed in again", connect: "Connected", turnOn: "Turned on" } as const;

function Shown({ card, state }: { readonly card: Card; readonly state: ConnectorCardState }) {
  return <ConnectorCard {...card} state={state} onAct={noop} onQuiet={noop} />;
}

const code = (kind: string, state: string) =>
  `platform=desk kind=${kind} state=${state} cause=none`;

function ConnectorCardGallery() {
  return (
    <div className="flex flex-col gap-6">
      {(["reconnect", "connect", "turnOn"] as const).map((kind) => (
        <GalleryState key={kind} title="A Bot needs a service" code={code(kind, "open")}>
          <Shown card={CARDS[kind]} state={{ state: "open", action: ACTIONS[kind] }} />
        </GalleryState>
      ))}
      {(["reconnect", "connect"] as const).map((kind) => (
        <GalleryState key={kind} title="Signing in" code={code(kind, "signingIn")}>
          <Shown
            card={CARDS[kind]}
            state={{
              state: "waiting",
              text: `Waiting for ${CARDS[kind].service}\u2026 Finish the sign-in in your browser.`,
              again: `Open ${CARDS[kind].service} again`,
              quiet: "Cancel",
            }}
          />
        </GalleryState>
      ))}
      {(["reconnect", "connect"] as const).map((kind) => (
        <GalleryState key={kind} title="Not signed in" code={code(kind, "notSignedIn")}>
          <Shown
            card={CARDS[kind]}
            state={{
              state: "open",
              action: "Try again",
              problem: "Not signed in. Nothing was changed.",
            }}
          />
        </GalleryState>
      ))}
      <GalleryState title="It works, and the computer settles the card in a moment">
        <Shown
          card={CARDS.reconnect}
          state={{ state: "waiting", text: "Linear works. Iris goes on\u2026", quiet: "Not now" }}
        />
      </GalleryState>
      {(["reconnect", "connect", "turnOn"] as const).map((kind) => (
        <GalleryState key={kind} title="Settled" code={code(kind, "resolved")}>
          <Shown
            card={CARDS[kind]}
            state={{ state: "settled", line: { result: DONE[kind], note: "2m" } }}
          />
        </GalleryState>
      ))}
      <GalleryState title="Put off on another device">
        <Shown
          card={CARDS.reconnect}
          state={{
            state: "settled",
            line: { result: "Not now", note: "Answered on iPhone \u00b7 2m" },
          }}
        />
      </GalleryState>
      <GalleryState title="Ended in another place" code={code("reconnect", "stale")}>
        <Shown
          card={CARDS.reconnect}
          state={{
            state: "settled",
            line: { result: "No longer needed", note: "Linear was disconnected." },
          }}
        />
      </GalleryState>
    </div>
  );
}

export const connectorCardEntries = {
  "connector-card": { covers: [ConnectorCard], render: ConnectorCardGallery },
} satisfies GalleryGroup;
