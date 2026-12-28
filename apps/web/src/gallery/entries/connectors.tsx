import {
  ConnectorsView,
  type ConnectorsViewProps,
} from "../../features/connectors/connectors-section.tsx";
import { ConnectorMark } from "../../ui/index.ts";
import type { GalleryGroup } from "../entry.ts";
import {
  ADDED_ROWS,
  AWAY_ROWS,
  BROKEN_ROWS,
  CONNECTED_ROWS,
  REPLACED_ROWS,
  rowOf,
  TURNED_OFF_ROWS,
} from "../fixtures-connectors.ts";
import { GalleryState } from "../gallery-frame.tsx";

// DeskBotConnectors (decision 0218, SIGO-1362): the section of Bot settings in each of its states, and
// the marks of the services.

const noop = () => undefined;

function Section(props: Partial<ConnectorsViewProps>) {
  return (
    <div className="w-88 rounded-card bg-surface-card p-2">
      <ConnectorsView
        botName="Iris"
        computerName="MacBook Pro"
        rows={CONNECTED_ROWS}
        reading="live"
        onBack={noop}
        onAdd={noop}
        onTryAgain={noop}
        onChangeLevel={noop}
        onTurnOn={noop}
        onUndo={noop}
        onReconnect={noop}
        onReview={noop}
        onUseAnother={noop}
        {...props}
      />
    </div>
  );
}

function ConnectorsGallery() {
  return (
    <div className="flex flex-col gap-6">
      <GalleryState title="Connected" code="view=list">
        <Section />
      </GalleryState>
      <GalleryState title="None yet" code="view=connectorsEmpty">
        <Section rows={[]} />
      </GalleryState>
      <GalleryState title="What the Bot does not use" code="view=connectorsOff">
        <Section initial={{ offOpen: true }} />
      </GalleryState>
      <GalleryState title="Sign-in expired, and Changed" code="view=connectorsBroken">
        <Section rows={BROKEN_ROWS} />
      </GalleryState>
      <GalleryState title="Computer offline" code="view=connectorsOffline">
        <Section
          rows={AWAY_ROWS}
          reading="offline"
          botName="Sentry on-call"
          computerName="Mac mini"
        />
      </GalleryState>
      <GalleryState title="Loading" code="view=connectorsLoading">
        <Section rows={undefined} />
      </GalleryState>
      <GalleryState title="Loading for too long" code="view=connectorsSlow">
        <Section rows={undefined} initial={{ slow: true }} />
      </GalleryState>
      <GalleryState title="The computer did not answer" code="failed">
        <Section rows={undefined} reading="failed" />
      </GalleryState>
      <GalleryState title="Just turned off" code="view=connectorsTurnedOff">
        <Section
          rows={TURNED_OFF_ROWS}
          changes={new Map([["conn_linear", { kind: "turnedOff", level: "write" }]])}
        />
      </GalleryState>
      <GalleryState title="Another account took its place" code="view=connectorsReplaced">
        <Section
          rows={REPLACED_ROWS}
          changes={
            new Map([["conn_github_one", { kind: "replaced", other: rowOf("conn_github") }]])
          }
        />
      </GalleryState>
      <GalleryState title="Just connected" code="view=connectorsAdded">
        <Section rows={ADDED_ROWS} fresh="conn_notion" />
      </GalleryState>
      <GalleryState title="A change that was not kept" code="failed change">
        <Section failed="conn_sentry" />
      </GalleryState>
    </div>
  );
}

const MARKS = ["github", "linear", "sentry", "notion", "vercel", "cloudflare", "url"] as const;

function MarkGallery() {
  return (
    <div className="flex flex-col gap-6">
      {[false, true].map((quiet) =>
        MARKS.map((of) => (
          <GalleryState key={`${of}-${quiet}`} title={of} code={`of=${of} quiet=${quiet}`}>
            <ConnectorMark mark={of === "url" ? undefined : of} quiet={quiet} className="size-6" />
          </GalleryState>
        )),
      )}
    </div>
  );
}

export const connectorEntries = {
  connectors: { covers: [], render: ConnectorsGallery },
  "connector-mark": { covers: [ConnectorMark], render: MarkGallery },
} satisfies GalleryGroup;
