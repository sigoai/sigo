import {
  ANSWERING_TITLE,
  answeringLevels,
  countRules,
  type BotDocument,
  type BotSummary,
  type OutsideConversation,
} from "@sigo/bots/contract";
import type { BotActionTarget } from "@sigo/bots/headless";
import { useBotChatAccounts } from "@sigo/chat-apps/headless";
import type { CloudUsageSummary } from "@sigo/cloud-environments/contract";
import { connectionStateOf, listBotConnections } from "@sigo/connectors/headless";
import { botComputerName } from "@sigo/model-access/headless";

import {
  ConnectorMark,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  StatusDot,
  cn,
} from "../../ui/index.ts";
import { useBotConnectors } from "../connectors/connectors-api.ts";
import { formatRoutineTrigger, localOffsetMinutes } from "../routines/routine-schedule.ts";
import { useBotRoutines } from "../routines/routines-api.ts";
import { skillNeedsReview } from "../skills/bot-skill-rows.tsx";
import { useBotSkills } from "../skills/skills-api.ts";
import { useUnsavedBotDocuments } from "./bot-document-drafts.ts";
import { BotHomePage, BotHomeUnsavedMarker } from "./bot-home-card.tsx";
import { BOT_HOME_TITLES, type BotHomeView } from "./bot-home-view.ts";
import { BotModelRow } from "./bot-model-row.tsx";
import { cloudTimeLeft } from "./bot-place.ts";
import {
  BOT_SETTINGS_ROW_BUTTON_CLASS,
  BotSettingsChoice,
  BotSettingsMenuRow,
  BotSettingsPageRow,
  BotSettingsSection,
} from "./bot-settings-section.tsx";
import type { BotModel } from "./use-bot-model.ts";

/** Marks of connectors that fit beside the name of the row. */
const SHOWN_MARKS = 4;

export interface BotSettingsPageProps {
  readonly environmentId: string;
  readonly bot: BotSummary;
  readonly target: BotActionTarget;
  readonly model: BotModel;
  readonly documents: readonly BotDocument[];
  /** What other people asked the Bot in a chat app. Undefined while that is not known. */
  readonly outsideConversations?: readonly OutsideConversation[] | undefined;
  /** The name of the computer that the Bot is on. */
  readonly computerName: string;
  /** False while the computer is away: what is read from it cannot be opened then. */
  readonly canReadLive: boolean;
  /** Name of the Bot's own computer while it cannot be reached. A Cloud computer that sleeps has none. */
  readonly offlineComputer: string | undefined;
  readonly updatingBot: boolean;
  readonly deletingBot: boolean;
  /** Whether there is an account, which the Cloud computer belongs to. */
  readonly cloudOffered: boolean;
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
 * Settings (DeskBotMaterials `view=settings`, decision 0225): a few rows, each a word with its answer, and what to do
 * with the Bot itself.
 */
export function BotSettingsPage({
  environmentId,
  bot,
  target,
  model,
  documents,
  computerName,
  canReadLive,
  offlineComputer,
  updatingBot,
  deletingBot,
  cloudOffered,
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
  const offered = places.filter(
    ({ runtime }) => runtime === "local" || cloudOffered || bot.runtime === "cloud",
  );
  const row = { environmentId, botId: bot.id, enabled: canReadLive, onOpen };

  return (
    <BotHomePage title={BOT_HOME_TITLES.settings}>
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
            {offered.map(({ runtime, name, note }) => (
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
        <RoutinesRow {...row} />
        <KnowledgeRow {...row} documents={documents} />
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
    </BotHomePage>
  );
}

/**
 * What the Bot knows (DeskBotMaterials `view=knowledge`). What each of them is stands under its name, because the
 * words alone do not say it.
 */
export function BotKnowledgePage({
  environmentId,
  bot,
  documents,
  outsideConversations,
  canReadLive,
  onBack,
  onOpen,
}: Pick<
  BotSettingsPageProps,
  "environmentId" | "bot" | "documents" | "outsideConversations" | "canReadLive" | "onOpen"
> & {
  readonly onBack: () => void;
}) {
  const skills = useSkillCounts(environmentId, bot.id, canReadLive);
  const unsaved = useUnsavedBotDocuments({ environmentId, botId: bot.id }, documents);
  return (
    <BotHomePage title={BOT_HOME_TITLES.knowledge} to={BOT_HOME_TITLES.settings} onBack={onBack}>
      <BotSettingsSection label="Knowledge" quiet lined>
        <BotSettingsPageRow
          title={BOT_HOME_TITLES.rules}
          sub="What you always want"
          value={countRules(documents)}
          marker={unsaved.includes("soul") && <BotHomeUnsavedMarker />}
          data-slot="bot-knowledge-row"
          data-of="rules"
          onOpen={() => onOpen({ page: "rules" })}
        />
        <BotSettingsPageRow
          title={BOT_HOME_TITLES.memory}
          sub={`What ${bot.name} learned by itself`}
          value={bot.memoryNoteCount}
          marker={unsaved.includes("memory") && <BotHomeUnsavedMarker />}
          data-slot="bot-knowledge-row"
          data-of="memory"
          onOpen={() => onOpen({ page: "memory" })}
        />
        <BotSettingsPageRow
          title={BOT_HOME_TITLES.skills}
          sub="What it can do step by step"
          value={skills.inUse}
          marker={skills.waits && <NeedsYou />}
          data-slot="bot-knowledge-row"
          data-of="skills"
          onOpen={() => onOpen({ page: "skills" })}
        />
        <BotSettingsPageRow
          title={BOT_HOME_TITLES.outsideList}
          sub="What people asked in chat apps"
          value={outsideConversations?.length}
          data-slot="bot-knowledge-row"
          data-of="outside"
          onOpen={() => onOpen({ page: "outsideList" })}
        />
      </BotSettingsSection>
    </BotHomePage>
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

/** The app through which people reach the Bot, with a mark when it needs a hand (decision 0220). */
function ChatAppsRow({
  target,
  botId,
  enabled,
  disabled,
  onOpen,
}: PageRowProps & { readonly target: BotActionTarget; readonly disabled: boolean }) {
  const { accounts } = useBotChatAccounts(target.environmentKey, target.rpc, botId, enabled);
  const account = accounts.data?.[0];
  return (
    <BotSettingsPageRow
      title={BOT_HOME_TITLES.chatApps}
      value={accounts.data ? (account ? "Telegram" : "None") : undefined}
      marker={
        account && account.status !== "connected" && account.status !== "connecting" && <NeedsYou />
      }
      disabled={disabled}
      data-slot="bot-chat-apps-row"
      onOpen={() => onOpen({ page: "chatApps" })}
    />
  );
}

function RoutinesRow({ environmentId, botId, enabled, onOpen }: PageRowProps) {
  const { data } = useBotRoutines(environmentId, botId, enabled);
  const active = data?.routines.filter((routine) => routine.enabled) ?? [];
  const [first] = active;
  let value: string | undefined;
  if (first?.trigger && active.length === 1)
    value = formatRoutineTrigger(first.trigger, localOffsetMinutes());
  else if (first) value = `${active.length} on`;
  else if (data) value = data.routines.length > 0 ? "Off" : "None";
  return (
    <BotSettingsPageRow
      title={BOT_HOME_TITLES.routines}
      value={value}
      disabled={!enabled}
      data-slot="bot-routines-row"
      onOpen={() => onOpen({ page: "routines" })}
    />
  );
}

function KnowledgeRow({
  environmentId,
  botId,
  enabled,
  documents,
  onOpen,
}: PageRowProps & { readonly documents: readonly BotDocument[] }) {
  const rules = countRules(documents);
  const skills = useSkillCounts(environmentId, botId, enabled);
  const parts = [
    rules > 0 && (rules === 1 ? "1 rule" : `${rules} rules`),
    skills.inUse > 0 && (skills.inUse === 1 ? "1 skill" : `${skills.inUse} skills`),
  ].filter(Boolean);
  return (
    <BotSettingsPageRow
      title={BOT_HOME_TITLES.knowledge}
      value={parts.join(", ") || undefined}
      marker={skills.waits && <NeedsYou />}
      data-slot="bot-knowledge-open"
      onOpen={() => onOpen({ page: "knowledge" })}
    />
  );
}

/** How many skills the Bot uses, and whether one waits to be read. */
function useSkillCounts(environmentId: string, botId: string, enabled: boolean) {
  const { skills } = useBotSkills(environmentId, botId, enabled);
  return {
    inUse: skills.filter((skill) => skill.enabledForBot && !skillNeedsReview(skill)).length,
    waits: skills.some(skillNeedsReview),
  };
}

function NeedsYou() {
  return (
    <>
      <StatusDot status="attention" variant="dot" className="size-1.75 flex-none" />
      <span className="sr-only">Needs you</span>
    </>
  );
}
