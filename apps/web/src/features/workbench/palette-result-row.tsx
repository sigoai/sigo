import type { BotSummary } from "@sigo/bots/contract";
import type { PaletteItemStatus, PaletteResult } from "@sigo/commands";
import { TASK_LABEL_COLORS } from "@sigo/tasks/contract";
import { ChevronRight, FileText, Hash } from "lucide-react";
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
import { TaskParentTitle } from "../tasks/task-parent-title.tsx";

// One row of the Command palette Results list (DeskPalette `results`, decision 0130): lead tile, title with matched
// characters in `accent`, subtitle, status dot, kind label in `fg-subtle`, then the effective shortcut. Command rows keep
// the SIGO-231 legacy binding labels (aliases and `Unbound`).

const STATUS_DOT: Readonly<Record<PaletteItemStatus, Status>> = {
  "Needs you": "attention",
  Error: "attention",
  "In progress": "active",
  Done: "done",
  Idle: "idle",
};

/** Title split into plain and matched spans; matched characters use the accent color. */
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
        // oxlint-disable-next-line react/no-array-index-key -- spans are positional slices of one title
        key={index}
        data-slot="palette-hit"
        className="bg-transparent text-accent"
      >
        {span.text}
      </mark>
    ) : (
      // oxlint-disable-next-line react/no-array-index-key -- spans are positional slices of one title
      <span key={index}>{span.text}</span>
    ),
  );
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
    case "label": {
      const color = TASK_LABEL_COLORS.find(
        (token) => token === result.item.accessories?.label?.color,
      );
      return (
        <span className="grid w-5.5 flex-none place-items-center">
          {color && <TaskLabelDot color={color} />}
        </span>
      );
    }
    case "task":
      return (
        <GlyphTile>
          <Hash className="size-3.5" />
        </GlyphTile>
      );
    case "explainer":
      return (
        <GlyphTile>
          <FileText className="size-3.5" />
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

export function PaletteResultRow({
  result,
  bot,
  showKind = true,
  switchHint,
  onSelect,
  onPointerEnter,
}: {
  result: PaletteResult;
  /** Entry chord shown on the selected row while Spaces quick switch is armed (DeskPalette `spaces-switching`). */
  switchHint?: string | undefined;
  /** Kind label at the end of the row; hidden in a kind Scope, where every row has the same kind. */
  showKind?: boolean;
  /** Cached Bot summary behind a Bot row, for its avatar. */
  bot?: BotSummary | undefined;
  onSelect: () => void;
  onPointerEnter?: (() => void) | undefined;
}) {
  const { item, kind, highlight, subtitleMatch, id } = result;
  const status = item.accessories?.agentState;
  const label = item.accessories?.label;
  const parent = item.accessories?.parent;
  const shortcuts = item.accessories?.shortcut ?? [];
  // The current Space is last in the Spaces Scope and says so (decision 0130).
  const subtitle = result.current
    ? [item.subtitle, "Current"].filter(Boolean).join(" · ")
    : item.subtitle;
  return (
    <CommandItem
      value={id}
      disabled={item.accessories?.unavailable !== undefined}
      onSelect={onSelect}
      onPointerEnter={onPointerEnter}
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
          className={cn("truncate font-medium", label && "max-w-[32ch] min-w-0")}
          title={label ? item.title : undefined}
        >
          <Highlighted text={item.title} positions={highlight} />
        </span>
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
      {switchHint && <CommandShortcut className="ml-0">{switchHint}</CommandShortcut>}
      {item.ref.kind === "command" && shortcuts.length === 0 && (
        <CommandShortcut className="ml-0">Unbound</CommandShortcut>
      )}
    </CommandItem>
  );
}
