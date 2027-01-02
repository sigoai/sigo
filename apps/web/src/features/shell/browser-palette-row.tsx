import type { BotSummary } from "@sigo/bots/contract";
import type { PaletteItem, PaletteItemStatus, PaletteResult } from "@sigo/commands";
import { TASK_LABEL_COLORS } from "@sigo/tasks/contract";
import { ChevronRight, FileText, Folder, Hash, Laptop, Layers, SquareTerminal } from "lucide-react";
import type { ReactNode } from "react";

import {
  BotAvatar,
  CommandItem,
  CommandShortcut,
  InitialTile,
  StatusDot,
  type Status,
  cn,
} from "../../ui/index.ts";
import { TaskLabelDot } from "../tasks/task-label-chip.tsx";
import {
  type activeTaskParentCommands,
  isTaskParentCommand,
  taskMoveCommands,
} from "../tasks/task-move-commands.ts";
import { TaskParentTitle } from "../tasks/task-parent-title.tsx";

const STATUS_DOT: Readonly<Record<PaletteItemStatus, Status>> = {
  "Needs you": "attention",
  Error: "attention",
  "In progress": "active",
  Done: "done",
  Idle: "idle",
};

/** Title split into plain and matched spans; matched characters are underlined, since the title is already medium weight (decision 0176). */
function Highlighted({ text, positions }: { text: string; positions: readonly number[] }) {
  if (positions.length === 0) return text;
  const hits = new Set(positions);
  const spans: { text: string; hit: boolean }[] = [];
  for (let index = 0; index < text.length; index += 1) {
    const hit = hits.has(index);
    const last = spans.at(-1);
    if (last && last.hit === hit) last.text += text.charAt(index);
    else spans.push({ text: text.charAt(index), hit });
  }
  return spans.map((span, index) =>
    span.hit ? (
      <mark
        // oxlint-disable-next-line react/no-array-index-key -- positional slices of one title
        key={index}
        data-slot="palette-hit"
        className="bg-transparent text-accent underline underline-offset-2"
      >
        {span.text}
      </mark>
    ) : (
      // oxlint-disable-next-line react/no-array-index-key -- positional slices of one title
      <span key={index}>{span.text}</span>
    ),
  );
}

function LabelDot({ token }: { token: string | undefined }) {
  const color = TASK_LABEL_COLORS.find((known) => known === token);
  return color && <TaskLabelDot color={color} />;
}

function GlyphTile({ children }: { children: ReactNode }) {
  return (
    <span
      aria-hidden="true"
      className="grid size-5.5 flex-none place-items-center rounded-tile bg-fill-regular text-fg-muted"
    >
      {children}
    </span>
  );
}

function Lead({ result, bot }: { result: PaletteResult; bot: BotSummary | undefined }) {
  switch (result.item.ref.kind) {
    case "bot":
      return bot ? (
        <BotAvatar
          seed={bot.avatar.seed}
          tone={bot.avatar.tone}
          size="sm"
          muted={bot.status === "paused"}
        />
      ) : (
        <InitialTile name={result.item.title} />
      );
    case "label":
      return (
        <span className="grid w-5.5 flex-none place-items-center">
          <LabelDot token={result.item.accessories?.label?.color} />
        </span>
      );
    case "task":
      return (
        <GlyphTile>
          <Hash className="size-3.5" />
        </GlyphTile>
      );
    case "task-view":
      return (
        <GlyphTile>
          <Layers className="size-3.5" />
        </GlyphTile>
      );
    case "explainer":
      return (
        <GlyphTile>
          <FileText className="size-3.5" />
        </GlyphTile>
      );
    case "terminal":
      return (
        <GlyphTile>
          <SquareTerminal className="size-3.5" />
        </GlyphTile>
      );
    case "space":
      return (
        <GlyphTile>
          <Folder className="size-3.5" />
        </GlyphTile>
      );
    case "computer":
      return (
        <GlyphTile>
          <Laptop className="size-3.5" />
        </GlyphTile>
      );
    case "command":
      return (
        <GlyphTile>
          <ChevronRight className="size-3.5" />
        </GlyphTile>
      );
    default:
      return <InitialTile name={result.item.title} />;
  }
}

export function BrowserPaletteResultRow({
  result,
  bot,
  showKind = true,
  onSelect,
}: {
  readonly result: PaletteResult;
  readonly showKind?: boolean;
  readonly bot?: BotSummary | undefined;
  readonly onSelect: () => void;
}) {
  const { item, kind, highlight, matchedLabels, subtitleMatch, id } = result;
  const unavailable = item.accessories?.unavailable !== undefined;
  const status = item.accessories?.agentState;
  const label = item.accessories?.label;
  const parent = item.accessories?.parent;
  const shortcuts = item.accessories?.shortcut ?? [];
  const subtitle = item.subtitle;
  return (
    <CommandItem
      value={id}
      disabled={unavailable}
      onSelect={onSelect}
      data-kind={item.ref.kind}
      className="gap-3 px-3 py-0 data-[disabled=true]:opacity-100"
    >
      <Lead result={result} bot={bot} />
      <span className="flex min-w-0 flex-1 items-baseline gap-2">
        {parent && (
          <>
            <TaskParentTitle parent={parent} className="max-w-[35%] min-w-7 shrink-[100000]" />
            <ChevronRight
              aria-hidden="true"
              className="size-3 flex-none self-center text-fg-subtle"
            />
          </>
        )}
        <span
          data-slot="palette-title"
          className={cn(
            "truncate font-medium",
            unavailable && "text-fg-subtle",
            label && "max-w-[32ch] min-w-0",
          )}
          title={label ? item.title : undefined}
        >
          <Highlighted text={item.title} positions={highlight} />
        </span>
        {matchedLabels?.map(({ name, color, positions }) => (
          <span
            key={name}
            data-slot="palette-label"
            title={name}
            className="flex max-w-45 min-w-0 flex-none items-baseline gap-1.5 text-label text-fg-muted"
          >
            <span className="grid flex-none self-center">
              <LabelDot token={color} />
            </span>
            <span className="min-w-0 truncate">
              <Highlighted text={name} positions={positions} />
            </span>
          </span>
        ))}
        {(subtitleMatch || subtitle) && (
          <span
            data-slot="palette-subtitle"
            className="min-w-0 truncate text-label text-fg-subtle group-data-[selected=true]:text-fg-muted"
          >
            {subtitleMatch && (
              <Highlighted text={subtitleMatch.text} positions={subtitleMatch.positions} />
            )}
            {subtitleMatch && subtitle && " · "}
            {subtitle}
          </span>
        )}
      </span>
      {label && (
        <span className="flex-none text-label text-fg-subtle tabular-nums group-data-[selected=true]:text-fg-muted">
          {label.openCount} {label.openCount === 1 ? "open Task" : "open Tasks"}
        </span>
      )}
      {status && <StatusDot status={STATUS_DOT[status]} variant="dot" />}
      {showKind && (
        <span
          data-slot="palette-kind"
          className="flex-none text-label text-fg-subtle group-data-[selected=true]:text-fg-muted"
        >
          {kind}
        </span>
      )}
      {shortcuts.map((binding, index) => (
        <CommandShortcut key={binding} className="ml-0">
          {index > 0 ? `Alias ${binding}` : binding}
        </CommandShortcut>
      ))}
    </CommandItem>
  );
}

export function botPaletteItems(bots: readonly BotSummary[]): PaletteItem[] {
  return bots.map((bot) => ({
    ref: { kind: "bot", environmentId: bot.environmentId, botId: bot.id },
    title: bot.name,
    ...(bot.status === "paused" && { subtitle: "Paused" }),
    searchTerms: [bot.name],
    primaryCommand: "open-bot",
    enterable: false,
  }));
}

export function searchCommandsEntry(): PaletteItem {
  return {
    ref: { kind: "command", commandId: "search-commands" },
    title: "Search Commands",
    searchTerms: ["commands", "actions"],
    primaryCommand: "search-commands",
    enterable: true,
  };
}

export function buildCommandItems({
  taskParentCommands,
  onNewBot,
  onShowBots,
}: {
  taskParentCommands: ReturnType<typeof activeTaskParentCommands.getState>["commands"];
  onNewBot?: (() => void) | undefined;
  onShowBots?: (() => void) | undefined;
}): PaletteItem[] {
  const items: PaletteItem[] = [];
  for (const command of taskMoveCommands) {
    if (!isTaskParentCommand(command.id)) continue;
    if (!taskParentCommands?.[command.id]) continue;
    items.push({
      ref: { kind: "command", commandId: command.id },
      title: command.title,
      ...(command.target && { subtitle: command.target }),
      searchTerms: [command.title, command.id],
      primaryCommand: command.id,
      enterable: false,
    });
  }
  if (onNewBot) {
    items.push({
      ref: { kind: "command", commandId: "new-bot" },
      title: "New Bot",
      searchTerms: ["create bot", "bot"],
      primaryCommand: "new-bot",
      enterable: false,
    });
  }
  if (onShowBots) {
    items.push({
      ref: { kind: "command", commandId: "show-bots" },
      title: "Show Bots in sidebar",
      searchTerms: ["restore the hidden Bots section", "sidebar"],
      primaryCommand: "show-bots",
      enterable: false,
    });
  }
  return items;
}
