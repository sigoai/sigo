// Feature Gallery entries for the pages of `IOSConnectors`: words and data are those of the board.
import type { ConnectorDecisionPayload } from "@sigo/bots/contract";
import { CONNECTOR_CATALOG, type McpFrozenTool } from "@sigo/connectors/contract";
import type {
  BotConnectionRow,
  BrowserSignInPhase,
  ConnectionGrantLevel,
  ConnectionStatus,
  DeviceSignInPhase,
} from "@sigo/connectors/headless";
import type { ComponentProps, ReactNode } from "react";
import { View } from "react-native";

import { ConnectionPage } from "../../../bots/connectors/connection-page.tsx";
import {
  ConnectorCard,
  type ConnectorCardState,
} from "../../../bots/connectors/connector-card.tsx";
import { ConnectorList } from "../../../bots/connectors/connector-list.tsx";
import { ReviewPage } from "../../../bots/connectors/review-page.tsx";
import { BrowserPage, CodePage, TokenPage } from "../../../bots/connectors/sign-in-pages.tsx";
import { SheetNoticeBar } from "../../../bots/sheet-notice-bar.tsx";
import { noop } from "../fixtures.ts";
import type { GalleryEntry, GalleryState } from "../gallery-types.ts";

const IRIS = { botName: "Iris", computerName: "MacBook Pro" };
const ON_CALL = { botName: "Sentry on-call", computerName: "Mac mini" };

function row(
  id: string,
  account: string,
  level: ConnectionGrantLevel,
  status: ConnectionStatus = "active",
): BotConnectionRow {
  const entry = CONNECTOR_CATALOG.find((item) => item.id === id);
  return {
    connection: {
      id: `${id}-${account}`,
      environmentId: "gallery",
      connectorId: id,
      kind: "catalog",
      displayName: account,
      externalAccountId: account,
      externalAccountLabel: account,
      scopes: [],
      status,
      updatedAt: 1,
    },
    name: entry?.name ?? id,
    entry,
    account,
    level,
  };
}

function added(name: string, host: string, status: ConnectionStatus = "active"): BotConnectionRow {
  const { connection } = row("mcp", "", "write", status);
  return {
    connection: {
      ...connection,
      id: host,
      kind: "owner_added",
      displayName: name,
      serverUrl: `https://${host}/mcp`,
    },
    name,
    entry: undefined,
    account: host,
    level: "write",
  };
}

const GITHUB = row("github", "zio-314", "write");
const LINEAR = row("linear", "Payments", "write");
const EXPIRED = row("linear", "Payments", "write", "reauth_required");
const SENTRY = row("sentry", "acme-app", "read");
const NARROW_OFF = row("github", "zio-314, only acme-app", "off");
const NOTION_OFF = row("notion", "Payments wiki", "off");
const NOTHING_ON = [
  row("github", "zio-314", "off"),
  row("linear", "Payments", "off"),
  row("sentry", "acme-app", "off"),
  NOTION_OFF,
];
const TEAM = row("sentry", "acme-app", "write");
const WIKI = added("Acme wiki", "wiki.acme.example");

const USED = [GITHUB, LINEAR, SENTRY];
const OFFERED = [NARROW_OFF, NOTION_OFF];

function List({
  notice,
  undo = true,
  ...props
}: Partial<ComponentProps<typeof ConnectorList>> & {
  readonly notice?: string;
  readonly undo?: boolean;
}) {
  return (
    <Page>
      <ConnectorList
        place={IRIS}
        rows={[...USED, ...OFFERED]}
        onOpen={noop}
        onTurnOn={noop}
        onReconnect={noop}
        onReview={noop}
        onTryAgain={noop}
        onClose={noop}
        {...props}
      />
      {notice !== undefined && (
        <SheetNoticeBar
          testID="connectors-notice"
          text={notice}
          action={undo ? { label: "Undo", testID: "connectors-undo", onPress: noop } : undefined}
        />
      )}
    </Page>
  );
}

function Page({ children }: { readonly children: ReactNode }) {
  return <View className="bg-surface-canvas">{children}</View>;
}

const state = (name: string, render: () => ReactNode): GalleryState => ({
  label: `state=${name}`,
  render,
});

const LONG = [
  row("github", "internationalization-platform-team", "write", "reauth_required"),
  row("linear", "payments-and-settlement-operations", "write"),
  added(
    "Customer data warehouse of the billing team",
    "warehouse.internal.acme.example",
    "changed",
  ),
];

const listStates: readonly GalleryState[] = [
  state("list", () => <List />),
  state("expired", () => <List rows={[GITHUB, EXPIRED, SENTRY, ...OFFERED]} />),
  state("changed", () => (
    <List place={ON_CALL} rows={[TEAM, added("Acme wiki", "wiki.acme.example", "changed")]} />
  )),
  state("nothingOn", () => <List rows={NOTHING_ON} />),
  state("empty", () => <List rows={[]} />),
  state("long", () => <List rows={[...LONG, ...OFFERED]} />),
  state("loading", () => <List rows={undefined} />),
  state("failed", () => <List rows={undefined} unread />),
  state("offline", () => (
    <List place={ON_CALL} rows={[TEAM, WIKI]} unreachable="computer_offline" />
  )),
  state("noConnection", () => (
    <List place={ON_CALL} rows={[TEAM, WIKI]} unreachable="no_connection" />
  )),
  state("turningOn", () => <List turningOn={new Set([NOTION_OFF.connection.id])} />),
  state("turnedOn", () => (
    <List
      rows={[...USED, { ...NOTION_OFF, level: "write" }, NARROW_OFF]}
      notice="Notion is on for Iris."
    />
  )),
  state("switched", () => (
    <List
      rows={[
        { ...NARROW_OFF, level: "write" },
        LINEAR,
        SENTRY,
        { ...GITHUB, level: "off" },
        NOTION_OFF,
      ]}
      notice="Iris uses GitHub as zio-314, only acme-app, now."
    />
  )),
  state("turnOnFailed", () => (
    <List notSaved={{ id: NOTION_OFF.connection.id, level: "write", unsure: false }} />
  )),
  state("turnedOff", () => (
    <List
      rows={[GITHUB, SENTRY, NARROW_OFF, { ...LINEAR, level: "off" }, NOTION_OFF]}
      notice="Linear is off for Iris."
    />
  )),
  state("reviewed", () => (
    <List
      place={ON_CALL}
      rows={[TEAM, WIKI]}
      notice="Sentry on-call can use Acme wiki again."
      undo={false}
    />
  )),
  state("reconnected", () => <List notice="Linear is connected again." undo={false} />),
];

function Connection(props: Partial<ComponentProps<typeof ConnectionPage>>) {
  return (
    <Page>
      <ConnectionPage
        place={IRIS}
        row={GITHUB}
        level="write"
        onChangeLevel={noop}
        onTurnOff={noop}
        onReconnect={noop}
        onReview={noop}
        onBack={noop}
        onClose={noop}
        {...props}
      />
    </Page>
  );
}

const connectionStates: readonly GalleryState[] = [
  state("manage", () => <Connection />),
  state("manageReadOnly", () => <Connection level="read" />),
  state("manageExpired", () => <Connection row={EXPIRED} />),
  state("notSaved", () => (
    <Connection notSaved={{ id: GITHUB.connection.id, level: "read", unsure: false }} />
  )),
];

const tool = (name: string, patch: Partial<McpFrozenTool>): McpFrozenTool => ({
  name,
  description: "",
  inputSchema: {},
  schemaHash: "a",
  effect: "external_send",
  enabled: true,
  drifted: true,
  liveInputSchema: {},
  liveSchemaHash: "a",
  ...patch,
});

const reviewStates: readonly GalleryState[] = [
  state("review", () => (
    <Page>
      <ReviewPage
        place={ON_CALL}
        serverName="Acme wiki"
        first={false}
        manifest={{
          connectionId: "wiki",
          serverUrl: "https://wiki.acme.example/mcp",
          serverName: "Acme wiki",
          approvedAt: 1,
          approvedBy: "owner",
          manifestHash: "a",
          liveManifestHash: "b",
          lastCheckedAt: 1,
          hasDrift: true,
          tools: [
            tool("update_page", {
              driftKind: "changed",
              description: "Replace the text of a page.",
              liveDescription: "Replace the text of a page and email everyone who follows it.",
            }),
            tool("share_page", {
              driftKind: "added",
              liveDescription: "Send a link to a page to someone by email.",
            }),
            tool("delete_page", { driftKind: "removed" }),
          ],
        }}
        onAllow={noop}
        onAskAgain={noop}
        onTurnOff={noop}
        onBack={noop}
        onClose={noop}
      />
    </Page>
  )),
];

const renderBrowser = (phase: BrowserSignInPhase) => () => (
  <Page>
    <BrowserPage
      place={IRIS}
      row={EXPIRED}
      phase={phase}
      onReopen={noop}
      onCancel={noop}
      onClose={noop}
    />
  </Page>
);

const browserStates: readonly GalleryState[] = [
  state("waiting", renderBrowser({ kind: "waiting", long: false })),
  state("cancelled", renderBrowser({ kind: "ended", problem: { kind: "cancelled" } })),
  state("signInFailed", renderBrowser({ kind: "ended", problem: { kind: "refused", code: "" } })),
];

const CODE = {
  userCode: "WDJB-MJHT",
  verificationUrl: "https://github.com/login/device",
  minutes: 15,
};

const renderCode = (phase: DeviceSignInPhase) => () => (
  <Page>
    <CodePage
      place={IRIS}
      name="GitHub"
      signIn={{ phase, restart: noop, skipChoice: noop }}
      onUseToken={noop}
      onCancel={noop}
      onClose={noop}
    />
  </Page>
);

const codeStates: readonly GalleryState[] = [
  state("code", renderCode({ kind: "code", code: CODE })),
  state("codeExpired", renderCode({ kind: "expired", code: CODE })),
];

const tokenStates: readonly GalleryState[] = [
  state("token", () => (
    <Page>
      <TokenPage
        place={IRIS}
        name="GitHub"
        lead="For an organization that does not allow the Sigo app on GitHub."
        onConnect={noop}
        onCancel={noop}
        onClose={noop}
      />
    </Page>
  )),
];

export const botConnectorsGalleryEntry: GalleryEntry = {
  component: "ConnectorsSheet",
  states: [
    ...listStates,
    ...connectionStates,
    ...reviewStates,
    ...browserStates,
    ...codeStates,
    ...tokenStates,
  ],
};

const RECONNECT: ConnectorDecisionPayload = {
  title: "Linear needs you to sign in again",
  ask: "reconnect",
  connectorId: "linear",
  service: "Linear",
  connectionId: "linear",
  account: "Payments",
};
const CONNECT: ConnectorDecisionPayload = {
  title: "Connect Notion for Iris?",
  ask: "connect",
  connectorId: "notion",
  service: "Notion",
  why: "to read the page you linked",
};
const TURN_ON: ConnectorDecisionPayload = {
  ...CONNECT,
  title: "Turn on Notion for Iris?",
  ask: "turn_on",
  connectionId: "notion",
  account: "Payments wiki",
};

const card = (
  label: string,
  payload: ConnectorDecisionPayload,
  cardState: ConnectorCardState = { kind: "open" },
): GalleryState => ({
  label,
  render: () => (
    <ConnectorCard
      payload={payload}
      place={IRIS}
      state={cardState}
      onStart={noop}
      onUseToken={noop}
      onReopen={noop}
      onCancel={noop}
      onNotNow={noop}
    />
  ),
});

export const connectorCardGalleryEntry: GalleryEntry = {
  component: "ConnectorCard",
  states: [
    card("kind=reconnect state=open", RECONNECT),
    card("kind=reconnect state=signingIn", RECONNECT, { kind: "signingIn", starting: false }),
    card("kind=reconnect state=notSignedIn", RECONNECT, {
      kind: "open",
      problem: "Not signed in. Nothing was changed.",
    }),
    card("kind=reconnect state=needsToken", RECONNECT, {
      kind: "open",
      problem: "This server takes a token.",
      withToken: true,
    }),
    card("kind=connect state=open", CONNECT),
    card("kind=turnOn state=open", TURN_ON),
  ],
};
