import type { ConnectionGrantLevel } from "@sigo/connectors/contract";
import {
  atStart,
  CONNECTION_STATE_COPY,
  connectionStateOf,
  listBotConnections,
  listCatalog,
  type BotConnectionRow,
} from "@sigo/connectors/headless";
import { useNavigate } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import { useEffect, useEffectEvent, useState, type ReactNode } from "react";

import { cn, Skeleton } from "../../ui/index.ts";
import { BotHomePage } from "../bots/bot-home-card.tsx";
import { BOT_HOME_TITLES, type BotConnectorsRequest } from "../bots/bot-home-view.ts";
import {
  BOT_SETTINGS_PILL_ACTION_CLASS,
  BOT_SETTINGS_ROW_BUTTON_CLASS,
  BOT_SETTINGS_TEXT_ACTION_CLASS,
  BotSettingsNote,
  BotSettingsSection,
} from "../bots/bot-settings-section.tsx";
import { settingsLink } from "../settings/settings-links.ts";
import { ConnectorLevelMenu, ConnectorRow, ConnectorRowButton } from "./connector-row.tsx";
import { useBotConnectors } from "./connectors-api.ts";
import { ConnectorDialog } from "./dialog/connector-dialog.tsx";
import { useConnectorDialog } from "./dialog/use-connector-dialog.ts";
import { useComputerFacts } from "./use-computer-facts.ts";
import { useConnectorChanges, type ConnectorChange } from "./use-connector-changes.ts";

/** After this the section says that it still waits. */
const SLOW_MS = 5_000;

/**
 * `Connectors`, a page of Bot settings (DeskBotMaterials `view=connectors*`, decisions 0218 and 0220): the connections of the
 * Bot's computer, what the Bot may do with each, and what fixes one that does not work.
 */
export function ConnectorsSection({
  environmentId,
  bot,
  offlineComputer,
  onTryAgain,
  request,
  onRequestDone,
  onBack,
}: {
  readonly environmentId: string;
  readonly bot: { readonly id: string; readonly name: string };
  /** Name of the computer while it cannot be reached. The rows are then the ones read last. */
  readonly offlineComputer?: string | undefined;
  /** Reaches for the offline computer again. */
  readonly onTryAgain: () => void;
  /** What the link to this Bot asked for. It is done once. */
  readonly request?: BotConnectorsRequest | undefined;
  readonly onRequestDone?: (() => void) | undefined;
  readonly onBack: () => void;
}) {
  const navigate = useNavigate();
  const offline = offlineComputer !== undefined;
  const api = useBotConnectors(environmentId, bot.id, !offline);
  const facts = useComputerFacts(environmentId);
  const computerName = offlineComputer ?? facts.computerName;
  const rows = api.data ? listBotConnections(api.data, bot.id) : undefined;
  const changes = useConnectorChanges(api, rows ?? [], bot.name);
  const dialog = useConnectorDialog({
    api,
    bot,
    computerName,
    onMade: (made) => {
      const entry = api.data?.catalog.find(({ id }) => id === made.connection.connectorId);
      changes.made(made, entry?.name ?? made.connection.displayName);
    },
  });

  const answer = useEffectEvent(() => {
    if (request === "add") dialog.openCatalog();
    onRequestDone?.();
  });
  // The dialog offers what the computer has, so it waits for the computer and its list.
  const ready = request === "add" ? rows !== undefined && !offline : request !== undefined;
  useEffect(() => {
    if (ready) answer();
  }, [ready]);

  return (
    <>
      <ConnectorsView
        botName={bot.name}
        computerName={computerName}
        rows={rows}
        reading={offline ? "offline" : api.error && !rows ? "failed" : "live"}
        changes={changes.changes}
        fresh={changes.fresh}
        failed={changes.failed}
        unconfirmed={changes.unconfirmed}
        onBack={onBack}
        onAdd={dialog.openCatalog}
        onTryAgain={offline ? onTryAgain : () => void api.refresh()}
        onChangeLevel={changes.changeLevel}
        onTurnOn={changes.turnOn}
        onUndo={changes.undo}
        onReconnect={dialog.reconnect}
        onReview={dialog.review}
        onUseAnother={(row) => {
          if (row.entry) dialog.signIn({ entry: row.entry, inUse: row });
        }}
      />
      <p role="status" className="sr-only">
        {changes.said}
      </p>
      <ConnectorDialog
        flow={dialog}
        catalog={api.data && listCatalog(api.data, bot, facts.botNames)}
        onTurnOn={changes.turnOn}
        onOpenSettings={(section) => void navigate(settingsLink(section))}
        onTurnOff={(connectionId) => {
          const row = rows?.find((item) => item.connection.id === connectionId);
          if (row) changes.changeLevel(row, "off");
        }}
      />
    </>
  );
}

const NO_CHANGES: ReadonlyMap<string, ConnectorChange> = new Map();

export interface ConnectorsViewProps {
  readonly botName: string;
  readonly computerName: string;
  /** Undefined until the computer has answered once. */
  readonly rows: readonly BotConnectionRow[] | undefined;
  readonly reading: "live" | "offline" | "failed";
  readonly changes?: ReadonlyMap<string, ConnectorChange> | undefined;
  readonly fresh?: string | undefined;
  readonly failed?: string | undefined;
  /** Nobody knows whether the computer kept the change of `failed`. */
  readonly unconfirmed?: boolean | undefined;
  readonly onBack: () => void;
  readonly onAdd: () => void;
  readonly onTryAgain: () => void;
  readonly onChangeLevel: (row: BotConnectionRow, level: ConnectionGrantLevel) => void;
  readonly onTurnOn: (row: BotConnectionRow) => void;
  readonly onUndo: (row: BotConnectionRow, change: ConnectorChange) => void;
  readonly onReconnect: (row: BotConnectionRow) => void;
  readonly onReview: (row: BotConnectionRow) => void;
  readonly onUseAnother: (row: BotConnectionRow) => void;
  /** Draws the state after a long wait, for the Gallery. */
  readonly initial?: { readonly slow?: boolean; readonly offOpen?: boolean } | undefined;
}

export function ConnectorsView({
  botName,
  computerName,
  rows,
  reading,
  changes = NO_CHANGES,
  fresh,
  failed,
  unconfirmed = false,
  onBack,
  onAdd,
  onTryAgain,
  onChangeLevel,
  onTurnOn,
  onUndo,
  onReconnect,
  onReview,
  onUseAnother,
  initial,
}: ConnectorsViewProps) {
  const [offOpen, setOffOpen] = useState(initial?.offOpen ?? false);
  const offline = reading === "offline";
  const isOff = (row: BotConnectionRow) =>
    row.level === "off" && changes.get(row.connection.id)?.kind !== "turnedOff";
  const mine = rows?.filter((row) => !isOff(row)) ?? [];
  const others = rows?.filter(isOff) ?? [];

  function rowOf(row: BotConnectionRow) {
    const { id } = row.connection;
    const state = connectionStateOf(row, offline);
    const { level } = row;
    const off = level === "off";
    const last = offline ? undefined : changes.get(id);
    // Somebody else may have changed it since, and then there is nothing to take back.
    const change = (last?.kind === "turnedOff") === off ? last : undefined;
    const { fix } = CONNECTION_STATE_COPY[state];
    // A service that this version does not list has nothing to sign in with.
    const fixes =
      !off && (fix === "Review" || row.entry || row.connection.serverUrl) ? fix : undefined;
    let action: ReactNode;
    if (change)
      action = (
        <ConnectorRowButton
          label="Undo"
          row={row}
          takesFocus={change.kind === "turnedOff"}
          onPress={() => onUndo(row, change)}
        />
      );
    else if (fixes)
      action = (
        <ConnectorRowButton
          label={fixes}
          row={row}
          onPress={() => (fixes === "Review" ? onReview(row) : onReconnect(row))}
        />
      );
    return (
      <ConnectorRow
        key={id}
        row={row}
        state={state}
        off={off}
        fresh={fresh === id}
        end={
          !off && (
            <ConnectorLevelMenu
              row={row}
              level={level}
              botName={botName}
              computerName={computerName}
              locked={offline}
              onChangeLevel={(next) => onChangeLevel(row, next)}
              onUseAnother={row.entry && (() => onUseAnother(row))}
            />
          )
        }
        action={action}
        aside={
          off &&
          !change && <ConnectorRowButton label="Turn on" row={row} onPress={() => onTurnOn(row)} />
        }
        why={whyOf(change, state, botName, computerName)}
        trouble={
          failed === id
            ? unconfirmed
              ? `Not confirmed: ${computerName} did not answer, so the change may have been saved. Check that it is on, then look again.`
              : `Not changed: ${computerName} did not answer. Check that it is on, then try again.`
            : undefined
        }
      />
    );
  }

  return (
    <BotHomePage
      title={BOT_HOME_TITLES.connectors}
      to={BOT_HOME_TITLES.settings}
      onBack={onBack}
      action={
        rows &&
        !offline && (
          <button
            type="button"
            aria-label="Add a connector"
            data-slot="connector-add"
            onClick={onAdd}
            className={`${BOT_SETTINGS_TEXT_ACTION_CLASS} mr-0`}
          >
            Add…
          </button>
        )
      }
    >
      <BotSettingsSection label={BOT_HOME_TITLES.connectors} quiet data-slot="bot-connectors">
        {offline && (
          <ConnectorsNote
            title={`${atStart(computerName)} is offline`}
            body="Wake it or turn it on. Then its connectors can be changed."
            onTryAgain={onTryAgain}
          />
        )}
        {reading === "failed" && (
          <ConnectorsNote
            title={`${atStart(computerName)} did not answer`}
            body="The sign-ins are kept there. Check that it is on, then try again."
            onTryAgain={onTryAgain}
          />
        )}
        {reading === "live" && !rows && (
          <ConnectorsLoading
            computerName={computerName}
            slow={initial?.slow}
            onTryAgain={onTryAgain}
          />
        )}
        {rows && !offline && mine.length === 0 && (
          <BotSettingsNote>
            With a connector, {botName} can read and change things in services like GitHub and
            Linear.
          </BotSettingsNote>
        )}
        <div className="bot-home-lined flex flex-col">
          {mine.map(rowOf)}
          {others.length > 0 && !offline && (
            <>
              <button
                type="button"
                aria-expanded={offOpen}
                data-slot="connectors-off"
                onClick={() => setOffOpen((open) => !open)}
                className={cn(BOT_SETTINGS_ROW_BUTTON_CLASS, "text-fg-muted")}
              >
                <span className="flex-1">Off</span>
                <span className="text-fg-subtle">{others.length}</span>
                <ChevronRight
                  aria-hidden="true"
                  className={cn(
                    "size-3 flex-none text-fg-subtle transition-transform",
                    offOpen && "rotate-90",
                  )}
                />
              </button>
              {offOpen && others.map(rowOf)}
            </>
          )}
        </div>
      </BotSettingsSection>
    </BotHomePage>
  );
}

function whyOf(
  change: ConnectorChange | undefined,
  state: ReturnType<typeof connectionStateOf>,
  botName: string,
  computerName: string,
): string | undefined {
  if (change?.kind === "turnedOff")
    return `Only for ${botName}. The sign-in stays on ${computerName}.`;
  if (change?.kind === "replaced")
    return `It takes the place of ${change.other.account || "the first account"}, which is off now.`;
  if (state === "changed")
    return `Its tools changed. ${botName} can’t use it until you review them.`;
  return state === "unreviewed" ? `${botName} can use it once you have read its tools.` : undefined;
}

/** One line above the rows for what they all share, with the next step. */
function ConnectorsNote({
  title,
  body,
  onTryAgain,
}: {
  readonly title: string;
  readonly body: string;
  readonly onTryAgain: () => void;
}) {
  return (
    <div
      role="status"
      data-slot="connectors-note"
      className="flex items-center gap-2.5 px-2 pt-1 pb-2 text-body leading-5"
    >
      <span className="min-w-0 flex-1">
        <span className="block font-semibold text-fg">{title}</span>
        <span className="block text-pretty text-fg-muted">{body}</span>
      </span>
      <button type="button" onClick={onTryAgain} className={BOT_SETTINGS_PILL_ACTION_CLASS}>
        Try again
      </button>
    </div>
  );
}

const BARS = ["w-[38%]", "w-[30%]", "w-[44%]"] as const;

function ConnectorsLoading({
  computerName,
  slow: startsSlow = false,
  onTryAgain,
}: {
  readonly computerName: string;
  readonly slow?: boolean | undefined;
  readonly onTryAgain: () => void;
}) {
  const [slow, setSlow] = useState(startsSlow);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), SLOW_MS);
    return () => clearTimeout(timer);
  }, []);
  return (
    <>
      {slow && (
        <ConnectorsNote
          title={`Still waiting for ${computerName}`}
          body="The sign-ins are kept there, so Sigo has to ask it."
          onTryAgain={onTryAgain}
        />
      )}
      <div aria-busy="true" aria-label="Loading connectors" role="group">
        {BARS.map((width) => (
          <div key={width} aria-hidden="true" className="flex h-12 items-center gap-2.5 px-2">
            <Skeleton className="size-4 rounded-capsule bg-fill-faint" />
            <Skeleton className={cn("h-2.5 rounded-capsule bg-fill-faint", width)} />
          </div>
        ))}
      </div>
    </>
  );
}
