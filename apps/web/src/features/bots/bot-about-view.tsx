import {
  botPurpose,
  countRules,
  nextBotAvatar,
  type BotAvatar,
  type BotDocument,
  type BotSummary,
} from "@sigo/bots/contract";
import { routinesSummary } from "@sigo/routines/headless";
import { skillsSummary } from "@sigo/skills/headless";
import { useRef, useState, type KeyboardEvent } from "react";
import { flushSync } from "react-dom";

import { BotAvatar as BotPicture, cn } from "../../ui/index.ts";
import { isComposingKey } from "../keyboard/terminal-keyboard-scope.ts";
import { useBotRoutines } from "../routines/routines-api.ts";
import { useBotSkills } from "../skills/skills-api.ts";
import { useUnsavedBotDocuments } from "./bot-document-drafts.ts";
import { BotHomeTabPage, BotHomeUnsavedMarker } from "./bot-home-card.tsx";
import { BOT_HOME_TITLES, type BotHomeView } from "./bot-home-view.ts";
import { BotSettingsPageRow, BotSettingsSection } from "./bot-settings-section.tsx";

/** The longest name that the Bot can have. */
const MAX_NAME = 80;

export interface BotAboutPageProps {
  readonly environmentId: string;
  readonly bot: BotSummary;
  readonly documents: readonly BotDocument[];
  /** False while the computer is away: nothing can be changed, or read from it, then. */
  readonly canReadLive: boolean;
  readonly updatingBot: boolean;
  readonly onRename: (name: string) => void;
  readonly onChangeAvatar: (avatar: BotAvatar) => void;
  readonly onOpen: (view: BotHomeView) => void;
}

/** About with what it says about skills and Routines, which is read from the computer. */
export function BotAboutPage({ environmentId, bot, canReadLive, ...props }: BotAboutPageProps) {
  const { skills } = useBotSkills(environmentId, bot.id, canReadLive);
  const { data } = useBotRoutines(environmentId, bot.id, canReadLive);
  return (
    <BotAbout
      {...props}
      environmentId={environmentId}
      bot={bot}
      canReadLive={canReadLive}
      skills={skillsSummary(skills)}
      routines={data && routinesSummary(data.routines)}
    />
  );
}

/**
 * About (DeskBotMaterials `view=about|aboutNew|aboutWaits`, decision 0255): who the Bot is, then its rules, what it
 * remembers, its skills and what it does by itself. What each of them is stands under its name, because the words alone
 * do not say it.
 */
export function BotAbout({
  environmentId,
  bot,
  documents,
  canReadLive,
  skills,
  routines,
  updatingBot,
  onRename,
  onChangeAvatar,
  onOpen,
}: BotAboutPageProps & {
  /** Undefined while they were not read. */
  readonly skills: ReturnType<typeof skillsSummary>;
  readonly routines: string | undefined;
}) {
  const unsaved = useUnsavedBotDocuments({ environmentId, botId: bot.id }, documents);
  const purpose = botPurpose(documents);
  return (
    <BotHomeTabPage tab="about">
      <div data-slot="bot-about" className="flex flex-col items-center px-4 pt-0.5 text-center">
        <button
          type="button"
          aria-label="Change picture"
          title="Change picture"
          data-slot="bot-picture"
          disabled={!canReadLive}
          onClick={() => {
            if (!updatingBot) onChangeAvatar(nextBotAvatar(bot.avatar));
          }}
          className={cn(PRESSABLE, "rounded-capsule p-1.5")}
        >
          <BotPicture seed={bot.avatar.seed} tone={bot.avatar.tone} size="lg" className="size-14" />
        </button>
        <BotName name={bot.name} disabled={!canReadLive} onRename={onRename} />
        <button
          type="button"
          data-slot="bot-purpose"
          title="Open Rules"
          onClick={() => onOpen({ page: "rules" })}
          className={cn(
            PRESSABLE,
            "mt-0.5 max-w-full px-2 py-0.5 text-body text-balance",
            purpose === undefined ? "text-fg-subtle" : "text-fg-muted",
          )}
        >
          <span className="line-clamp-3 wrap-anywhere">
            {purpose ?? `Say what ${bot.name} is for`}
          </span>
        </button>
      </div>
      <BotSettingsSection label={BOT_HOME_TITLES.about} quiet lined>
        <BotSettingsPageRow
          title={BOT_HOME_TITLES.rules}
          sub="What you always want"
          value={countRules(documents)}
          marker={unsaved.includes("soul") && <BotHomeUnsavedMarker />}
          data-slot="bot-rules-row"
          onOpen={() => onOpen({ page: "rules" })}
        />
        <BotSettingsPageRow
          title={BOT_HOME_TITLES.memory}
          sub={`What ${bot.name} learned by itself`}
          value={bot.memoryNoteCount}
          marker={unsaved.includes("memory") && <BotHomeUnsavedMarker />}
          data-slot="bot-memory-row"
          onOpen={() => onOpen({ page: "memory" })}
        />
        <BotSettingsPageRow
          title={BOT_HOME_TITLES.skills}
          sub={
            skills?.waiting
              ? `${skills.waiting.name} waits for you to read it`
              : "What it can do step by step"
          }
          value={skills?.inUse}
          waits={skills?.waiting !== undefined}
          data-slot="bot-skills-row"
          onOpen={() => onOpen({ page: "skills" })}
        />
        <BotSettingsPageRow
          title={BOT_HOME_TITLES.routines}
          sub="What it does by itself"
          value={routines}
          disabled={!canReadLive && !routines}
          data-slot="bot-routines-row"
          onOpen={() => onOpen({ page: "routines" })}
        />
      </BotSettingsSection>
    </BotHomeTabPage>
  );
}

const PRESSABLE =
  "cursor-pointer rounded-row border-0 bg-transparent transition-colors outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus disabled:cursor-default disabled:hover:bg-transparent";

const NAME = "mt-1 max-w-full rounded-row px-2 text-title-lg font-semibold text-fg";

/** A press on the name makes it a field. Enter or leaving the field saves it, and Escape keeps the old one. */
function BotName({
  name,
  disabled,
  onRename,
}: {
  readonly name: string;
  readonly disabled: boolean;
  readonly onRename: (name: string) => void;
}) {
  const [draft, setDraft] = useState<string>();
  const button = useRef<HTMLButtonElement>(null);

  function finish(next: string | undefined) {
    const trimmed = next?.trim();
    setDraft(undefined);
    if (trimmed && trimmed !== name) onRename(trimmed);
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (isComposingKey(event.nativeEvent)) return;
    if (event.key !== "Enter" && event.key !== "Escape") return;
    // Escape would also close a Bot home that lies over the conversation.
    event.preventDefault();
    event.stopPropagation();
    flushSync(() => finish(event.key === "Enter" ? draft : undefined));
    button.current?.focus();
  }

  if (draft !== undefined)
    return (
      <input
        type="text"
        data-slot="bot-name-input"
        aria-label="Name"
        value={draft}
        maxLength={MAX_NAME}
        autoFocus
        onFocus={(event) => event.target.select()}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={onKeyDown}
        onBlur={() => finish(draft)}
        className={cn(
          NAME,
          "w-full border-0 bg-fill-faint text-center ring-2 ring-line-focus outline-none ring-inset",
        )}
      />
    );
  return (
    <button
      ref={button}
      type="button"
      data-slot="bot-name"
      aria-label={`Rename ${name}`}
      disabled={disabled}
      onClick={() => setDraft(name)}
      className={cn(PRESSABLE, NAME)}
    >
      <span className="block truncate">{name}</span>
    </button>
  );
}
