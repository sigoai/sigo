import { ANSWERING_TITLE, answeringLevels, type BotSummary } from "@sigo/bots/contract";
import type { BotActionTarget } from "@sigo/bots/headless";
import { chatAppsSummary, useBotChatAccounts } from "@sigo/chat-apps/headless";
import type { CloudUsageSummary } from "@sigo/cloud-environments/contract";
import { connectionStateOf, listBotConnections } from "@sigo/connectors/headless";
import { botComputerName } from "@sigo/model-access/headless";

import {
  ConnectorMark,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  cn,
} from "../../ui/index.ts";
import { useBotConnectors } from "../connectors/connectors-api.ts";
import { BotHomeTabPage } from "./bot-home-card.tsx";
import { BOT_HOME_TITLES, type BotHomeView } from "./bot-home-view.ts";
import { BotModelRow } from "./bot-model-row.tsx";
import { cloudTimeLeft } from "./bot-place.ts";
import {
  BOT_SETTINGS_ROW_BUTTON_CLASS,
  BotSettingsChoice,
  BotSettingsMenuRow,
  BotSettingsPageRow,
  BotSettingsSection,
  NeedsYou,
} from "./bot-settings-section.tsx";
import type { BotModel } from "./use-bot-model.ts";

/** Marks of connectors that fit beside the name of the row. */
const SHOWN_MARKS = 4;

export interface BotSettingsPageProps {
  readonly environmentId: string;
  readonly bot: BotSummary;
  readonly target: BotActionTarget;
  readonly model: BotModel;
  /** The name of the computer that the Bot is on. */
  readonly computerName: string;
  /** False while the computer is away: what is read from it cannot be opened then. */
  readonly canReadLive: boolean;
  /** Name of the Bot's own computer while it cannot be reached. A Cloud computer that sleeps has none. */
  readonly offlineComputer: string | undefined;
  readonly updatingBot: boolean;
  readonly deletingBot: boolean;
  readonly cloudUsage: CloudUsageSummary | undefined;
  readonly onOpenMigration: (direction: "to_cloud" | "to_local") => void;
  readonly onTogglePause: () => void;
  /** Asks before the Bot forgets this conversation (decision 0205). */
  readonly onStartFresh: () => void;
  /** Asks before it deletes. */
  readonly onDelete: () => void;
  readonly onOpen: (view: BotHomeView) => void;
}

/**
 * Settings (DeskBotMaterials `view=settings`, decision 0255): a few rows, each a word with its answer, and what to do
 * with the Bot itself.
 */
export function BotSettingsPage({
  environmentId,
  bot,
  target,
  model,
  computerName,
  canReadLive,
  offlineComputer,
  updatingBot,
  deletingBot,
  cloudUsage,
  onOpenMigration,
  onTogglePause,
  onStartFresh,
  onDelete,
  onOpen,
}: BotSettingsPageProps) {
  const places = [
    {
      runtime: "local",
      name: bot.runtime === "local" ? computerName : "This computer",
      note: "While it is awake",
    },
    {
      runtime: "cloud",
      name: "Cloud computer",
      note: cloudUsage && cloudTimeLeft(cloudUsage),
    },
  ] as const;
  const row = { environmentId, botId: bot.id, enabled: canReadLive, onOpen };

  return (
    <BotHomeTabPage tab="settings">
      <BotSettingsSection label="Where it runs" quiet lined>
        <BotSettingsMenuRow
          title="Computer"
          slot="bot-computer-menu"
          value={places.find(({ runtime }) => runtime === bot.runtime)?.name ?? computerName}
        >
          {/* Another computer opens a dialog first: moving takes a while. */}
          <DropdownMenuRadioGroup
            value={bot.runtime}
            onValueChange={(next) => {
              if (next !== bot.runtime) onOpenMigration(next === "cloud" ? "to_cloud" : "to_local");
            }}
          >
            {places.map(({ runtime, name, note }) => (
              <DropdownMenuRadioItem key={runtime} value={runtime}>
                <BotSettingsChoice
                  name={runtime === bot.runtime ? name : `${name}\u2026`}
                  note={note}
                />
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </BotSettingsMenuRow>
        <BotModelRow
          model={model}
          computerLabel={botComputerName(bot.runtime)}
          onOpenModels={() => onOpen({ page: "model" })}
        />
      </BotSettingsSection>

      <BotSettingsSection label="How it works" quiet lined>
        <BotSettingsPageRow
          title={ANSWERING_TITLE}
          value={answeringLevels(bot.name).find(({ id }) => id === bot.autonomyLevel)?.label}
          data-slot="bot-asks-row"
          onOpen={() => onOpen({ page: "asks" })}
        />
        {/* While its computer is offline the page shows what was read last. */}
        <ConnectorsRow {...row} disabled={!canReadLive && offlineComputer === undefined} />
        <ChatAppsRow
          {...row}
          target={target}
          disabled={!canReadLive && offlineComputer === undefined}
        />
      </BotSettingsSection>

      <BotSettingsSection label="This Bot" quiet lined>
        <button
          type="button"
          data-slot="bot-pause-button"
          disabled={updatingBot}
          onClick={onTogglePause}
          className={BOT_SETTINGS_ROW_BUTTON_CLASS}
        >
          {bot.status === "paused" ? "Resume" : "Pause"}
        </button>
        <button
          type="button"
          data-slot="bot-fresh-start-button"
          onClick={onStartFresh}
          className={BOT_SETTINGS_ROW_BUTTON_CLASS}
        >
          Start fresh…
        </button>
        <button
          type="button"
          data-slot="bot-delete-button"
          disabled={deletingBot}
          onClick={onDelete}
          className={cn(BOT_SETTINGS_ROW_BUTTON_CLASS, "text-danger")}
        >
          Delete…
        </button>
      </BotSettingsSection>
    </BotHomeTabPage>
  );
}

interface PageRowProps {
  readonly environmentId: string;
  readonly botId: string;
  readonly enabled: boolean;
  readonly onOpen: (view: BotHomeView) => void;
}

function ConnectorsRow({
  environmentId,
  botId,
  enabled,
  disabled,
  onOpen,
}: PageRowProps & { readonly disabled: boolean }) {
  const { data } = useBotConnectors(environmentId, botId, enabled);
  const rows = data && listBotConnections(data, botId).filter(({ level }) => level !== "off");
  const more = rows ? rows.length - SHOWN_MARKS : 0;
  return (
    <BotSettingsPageRow
      title={BOT_HOME_TITLES.connectors}
      value={
        rows &&
        (rows.length === 0 ? (
          "None"
        ) : (
          <span className="flex items-center gap-2">
            {rows.slice(0, SHOWN_MARKS).map(({ connection, entry }) => (
              <ConnectorMark key={connection.id} mark={entry?.mark} className="size-3.75" />
            ))}
            {more > 0 && <span aria-hidden="true">+{more}</span>}
            <span className="sr-only">{rows.map(({ name }) => name).join(", ")}</span>
          </span>
        ))
      }
      marker={rows?.some((row) => connectionStateOf(row) !== "connected") && <NeedsYou />}
      disabled={disabled}
      data-slot="bot-connectors-row"
      onOpen={() => onOpen({ page: "connectors" })}
    />
  );
}

/** The apps through which people reach the Bot, with a mark when one needs a hand (decision 0220). */
function ChatAppsRow({
  target,
  botId,
  enabled,
  disabled,
  onOpen,
}: PageRowProps & { readonly target: BotActionTarget; readonly disabled: boolean }) {
  const { accounts } = useBotChatAccounts(target.environmentKey, target.rpc, botId, enabled);
  const { value, needsYou } = chatAppsSummary(accounts.data);
  return (
    <BotSettingsPageRow
      title={BOT_HOME_TITLES.chatApps}
      value={value}
      marker={needsYou && <NeedsYou />}
      disabled={disabled}
      data-slot="bot-chat-apps-row"
      onOpen={() => onOpen({ page: "chatApps" })}
    />
  );
}
