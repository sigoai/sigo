// `Connectors` of one Bot (board IOSConnectors, ADR-0110): the phone turns on what the computer is signed in to, sets
// what the Bot may do, and signs in again. It adds no service (rule T16).
import {
  connectionStateOf,
  listBotConnections,
  useBotConnectors,
  useDeviceSignIn,
  type BotConnectors,
  type ConnectionView,
} from "@sigo/connectors/headless";
import type { ComponentProps } from "react";
import { Text, View } from "react-native";

import { useNetworkReconnect } from "../../app-signals.ts";
import { relayConnectionFor } from "../../environment/relay.ts";
import {
  ConnectorMark,
  SettingsRow,
  Sheet,
  StateMark,
  useSheet,
  type SheetController,
} from "../../ui/index.ts";
import { SheetNoticeBar } from "../sheet-notice-bar.tsx";
import { ConnectionPage } from "./connection-page.tsx";
import { ConnectorList, unsavedText, type ConnectorsUnreachable } from "./connector-list.tsx";
import { ReviewPage } from "./review-page.tsx";
import type { ConnectorsPlace } from "./sheet-parts.tsx";
import type { SignInRow } from "./sign-in-browser.ts";
import { BrowserPage, CodePage, TokenPage } from "./sign-in-pages.tsx";
import { useConnectorsFlow, type ConnectorsStart } from "./use-connectors-flow.ts";

export interface ConnectorsTarget {
  readonly service: URL;
  readonly environmentId: string;
  readonly bot: { readonly id: string; readonly name: string };
  readonly computerName: string;
  /** Whether the account says that the computer can answer. */
  readonly online: boolean;
}

/** Marks of connectors that fit beside the name of the row. */
const SHOWN_MARKS = 4;

/** The row in Bot settings: what this Bot uses. It opens the sheet. */
export function ConnectorsRow(target: ConnectorsTarget) {
  const sheet = useSheet();
  const phoneOnline = useNetworkReconnect().online;
  const relay = relayConnectionFor(target.service, target.environmentId);
  const unreachable = !phoneOnline
    ? "no_connection"
    : target.online
      ? undefined
      : "computer_offline";
  const api = useBotConnectors(relay.id, relay.rpc, target.bot.id, unreachable === undefined);
  const on =
    api.data && listBotConnections(api.data, target.bot.id).filter(({ level }) => level !== "off");
  const more = on ? on.length - SHOWN_MARKS : 0;
  const needsYou = on?.some((row) => connectionStateOf(row) !== "connected") === true;
  const names = on?.map(({ name }) => name).join(", ") || "None";
  return (
    <>
      <SettingsRow
        last={false}
        testID="bot-connectors"
        accessibilityRole="button"
        accessibilityLabel={
          on ? `Connectors, ${names}${needsYou ? ". Needs you" : ""}` : "Connectors"
        }
        label="Connectors"
        value={
          on?.length === 0
            ? "None"
            : on && (
                <View className="flex-row items-center gap-2">
                  {on.slice(0, SHOWN_MARKS).map(({ connection, entry }) => (
                    <ConnectorMark key={connection.id} mark={entry?.mark} size={16} />
                  ))}
                  {more > 0 && <Text className="text-body text-fg-muted">{`+${more}`}</Text>}
                  {needsYou && <StateMark state="needs" />}
                </View>
              )
        }
        chevron
        onPress={() => void sheet.present()}
      />
      <ConnectorsSheet
        controller={sheet}
        api={api}
        relay={relay}
        bot={target.bot}
        computerName={target.computerName}
        unreachable={unreachable}
      />
    </>
  );
}

interface ConnectorsSheetProps {
  readonly controller: SheetController<void>;
  readonly api: BotConnectors;
  readonly relay: ReturnType<typeof relayConnectionFor>;
  readonly bot: ConnectorsTarget["bot"];
  readonly computerName: string;
  readonly unreachable?: ConnectorsUnreachable | undefined;
  /** Opens for one thing, and closes by itself after it. */
  readonly start?: ConnectorsStart | undefined;
}

export function ConnectorsSheet({ controller, ...content }: ConnectorsSheetProps) {
  return (
    <Sheet controller={controller} testID="connectors-sheet">
      <ConnectorsSheetContent {...content} onClose={() => controller.cancel()} />
    </Sheet>
  );
}

function ConnectorsSheetContent({
  api,
  relay,
  bot,
  computerName,
  unreachable,
  start,
  onClose,
}: Omit<ConnectorsSheetProps, "controller"> & { readonly onClose: () => void }) {
  const flow = useConnectorsFlow({
    api,
    rpc: relay.rpc,
    bot,
    computerName,
    start,
    onStarted: onClose,
  });
  const place = { botName: bot.name, computerName };
  return (
    <View className="bg-surface-canvas">
      <ConnectorsPage
        api={api}
        flow={flow}
        relay={relay}
        botId={bot.id}
        place={place}
        unreachable={unreachable}
        onClose={onClose}
      />
      {flow.notice && (
        // A native footer would make the sheet taller, and every row would move.
        <SheetNoticeBar
          testID="connectors-notice"
          text={flow.notice.text}
          action={
            flow.notice.undo && { label: "Undo", testID: "connectors-undo", onPress: flow.undo }
          }
        />
      )}
    </View>
  );
}

function ConnectorsPage({
  api,
  flow,
  relay,
  botId,
  place,
  unreachable,
  onClose,
}: {
  readonly api: BotConnectors;
  readonly flow: ReturnType<typeof useConnectorsFlow>;
  readonly relay: ReturnType<typeof relayConnectionFor>;
  readonly botId: string;
  readonly place: ConnectorsPlace;
  readonly unreachable: ConnectorsUnreachable | undefined;
  readonly onClose: () => void;
}) {
  const { step, rows } = flow;
  const rowOf = (id: string) => rows?.find(({ connection }) => connection.id === id);
  switch (step.name) {
    case "connection": {
      const row = rowOf(step.id);
      // Turned off or disconnected somewhere else, or its computer went away.
      if (!row || row.level === "off" || unreachable) break;
      return (
        <ConnectionPage
          place={place}
          row={row}
          level={row.level}
          notSaved={flow.notSaved?.id === step.id ? flow.notSaved : undefined}
          // A level is shown at the tap; only `Turn off` keeps the old one until it is done.
          turningOff={flow.turningOff.has(step.id)}
          onChangeLevel={(level) => flow.changeLevel(row, level)}
          onTurnOff={() => flow.turnOff(row)}
          onReconnect={() => flow.reconnect(row)}
          onReview={() => flow.review(row.connection)}
          onBack={flow.backToList}
          onClose={onClose}
        />
      );
    }
    case "review": {
      const { connection, manifest, problem } = step;
      const row = rowOf(connection.id);
      return (
        <ReviewPage
          place={place}
          serverName={row?.name ?? connection.displayName}
          first={connection.status === "unreviewed"}
          manifest={manifest}
          pending={flow.allowing}
          problem={problem}
          notTurnedOff={
            flow.notSaved?.id === connection.id
              ? unsavedText(flow.notSaved, place.computerName)
              : undefined
          }
          turningOff={flow.turningOff.has(connection.id)}
          onAllow={flow.allowTools}
          onAskAgain={() => flow.review(connection)}
          onTurnOff={() => row && flow.turnOff(row)}
          onBack={flow.backToList}
          onClose={onClose}
        />
      );
    }
    case "browser": {
      const { row } = step;
      const withToken = !row.entry || row.entry.signIn.includes("token");
      return (
        <BrowserPage
          place={place}
          row={row}
          phase={flow.browser.phase}
          onReopen={flow.browser.reopen}
          onUseToken={withToken ? () => flow.chooseToken(row) : undefined}
          onCancel={flow.backToList}
          onClose={onClose}
        />
      );
    }
    case "code":
      return (
        <CodeStep
          row={step.row}
          relay={relay}
          botId={botId}
          place={place}
          onConnected={flow.signedIn}
          onUseToken={
            step.row.entry?.signIn.includes("token") ? () => flow.chooseToken(step.row) : undefined
          }
          onCancel={flow.backToList}
          onClose={onClose}
        />
      );
    case "token": {
      const { row, pending, problem } = step;
      return (
        <TokenPage
          place={place}
          name={row.name}
          lead={
            row.entry?.signIn.includes("device_code")
              ? `For an organization that does not allow the Sigo app on ${row.name}.`
              : `Make a new token on the site of ${row.name}, then paste it here.`
          }
          pending={pending}
          problem={problem}
          onConnect={(token) => flow.connectToken(row, token)}
          onCancel={flow.backToList}
          onClose={onClose}
        />
      );
    }
    case "list":
      break;
  }
  return (
    <ConnectorList
      place={place}
      rows={rows}
      unreachable={unreachable}
      unread={api.error !== null}
      turningOn={flow.turningOn}
      notSaved={flow.notSaved}
      onOpen={flow.openRow}
      onTurnOn={flow.turnOn}
      onReconnect={flow.reconnect}
      onReview={(row) => flow.review(row.connection)}
      onTryAgain={() => void api.refresh()}
      onClose={onClose}
    />
  );
}

/** Asks the computer for a code while it is on screen, and nobody waits for it any more after that. */
function CodeStep({
  row,
  relay,
  botId,
  onConnected,
  ...page
}: Pick<ComponentProps<typeof CodePage>, "place" | "onUseToken" | "onCancel" | "onClose"> & {
  readonly row: SignInRow;
  readonly relay: ReturnType<typeof relayConnectionFor>;
  readonly botId: string;
  readonly onConnected: (connection: ConnectionView) => void;
}) {
  const signIn = useDeviceSignIn(
    relay.id,
    relay.rpc,
    {
      connectorId: row.connection ? row.connection.connectorId : row.entry.id,
      botId,
      reconnectConnectionId: row.connection?.id,
    },
    onConnected,
  );
  return <CodePage {...page} name={row.name} accessUrl={row.entry?.accessUrl} signIn={signIn} />;
}
