import { Text, View } from "nsh";

import {
  AgentMark,
  type AgentMarkState,
  BotMark,
  Icon,
  KeyCaps,
  keysOf,
  type SpaceIcon,
  SpaceMark,
  StateMark,
} from "../ui/index.ts";
import { paletteIcon } from "./palette-icons.ts";
import type { PaletteResultRowVm } from "./palette-types.ts";

export interface PaletteRowProps {
  readonly row: PaletteResultRowVm;
  readonly selected: boolean;
  readonly switchingKbd?: boolean;
  /** The mark of the Space of this row: null for a worktree, undefined when it is not listed. */
  readonly spaceIcon: (row: PaletteResultRowVm) => SpaceIcon | null | undefined;
  readonly onSelect: (row: PaletteResultRowVm) => void;
}

const LABEL_DOT_CLASSES: Readonly<Record<string, string>> = {
  "label-gray": "bg-label-gray",
  "label-red": "bg-label-red",
  "label-orange": "bg-label-orange",
  "label-yellow": "bg-label-yellow",
  "label-green": "bg-label-green",
  "label-teal": "bg-label-teal",
  "label-blue": "bg-label-blue",
  "label-violet": "bg-label-violet",
};

function resolveMark(statusDot: string | null): AgentMarkState | undefined {
  if (statusDot === "attention" || statusDot === "error") return "needs";
  if (statusDot === "active") return "working";
  if (statusDot === "done") return "done";
  return undefined;
}

/** What the row is, with the mark it has everywhere else in the window. */
function PaletteLead(props: Pick<PaletteRowProps, "row" | "spaceIcon">) {
  return (
    <View class="w-5 h-5 shrink-0 items-center justify-center">
      {() => {
        const row = props.row;
        const { kind, value, tone } = row.lead;
        switch (kind) {
          case "label-dot":
            return (
              <View
                class={`w-2 h-2 rounded-(--radius-capsule) ${LABEL_DOT_CLASSES[value] ?? "bg-label-blue"}`}
              />
            );
          case "space": {
            const icon = props.spaceIcon(row);
            if (icon) return <SpaceMark icon={icon} />;
            return <Icon name={icon === null ? "git-branch" : "folder"} size="md" tone="muted" />;
          }
          case "program":
            return <AgentMark agent={value} size="lg" />;
          case "bot":
            return <BotMark seed={Number(value)} tone={tone} />;
          default:
            return (
              <Icon name={paletteIcon(row)} size="md" tone={row.disabled ? "subtle" : "muted"} />
            );
        }
      }}
    </View>
  );
}

/**
 * Single 40px Command palette row (`DeskPalette.dc.html`, Decision 0130 / 0144).
 * Creates zero reactive signals so it can mount safely inside virtualized `<List>`.
 */
export function PaletteRow(props: PaletteRowProps) {
  return (
    <View
      testID={`palette-row-${props.row.id}`}
      role="option"
      accessibilityLabel={
        props.row.disabled && props.row.meta
          ? `${props.row.fullTitle}, ${props.row.meta}`
          : props.row.fullTitle
      }
      accessibilityState={{ selected: props.selected, disabled: props.row.disabled }}
      class={`h-[40px] flex-row items-center gap-3 px-3 rounded-(--radius-row) corner-squircle cursor-default select-none ${
        props.selected ? "bg-fill-selected" : "hover:bg-fill-hover"
      }`}
      onPress={() => props.onSelect(props.row)}
    >
      <PaletteLead row={props.row} spaceIcon={props.spaceIcon} />

      <View class="flex-1 min-w-0 flex-row items-baseline gap-2 overflow-hidden">
        {() => {
          const row = props.row;
          const isLabel = row.openCountLabel !== null;
          const titleColor = row.disabled ? "text-fg-disabled" : "text-fg";
          const hasMeta = Boolean(row.meta || row.metaMatch);
          return (
            <>
              <View
                class={`flex-row items-baseline shrink-0 overflow-hidden ${
                  isLabel ? "max-w-[260px]" : ""
                }`}
              >
                <Text class={`text-(--text-body-lg) font-medium truncate ${titleColor}`}>
                  {row.title.pre}
                  <Text class="font-semibold">{row.title.hit}</Text>
                  {row.title.post}
                </Text>
              </View>

              {hasMeta ? (
                <View class="flex-1 min-w-0 flex-row items-baseline overflow-hidden">
                  <Text class="text-(--text-label) text-fg-subtle truncate">
                    {row.metaMatch?.pre}
                    <Text class="font-semibold text-fg-muted">{row.metaMatch?.hit}</Text>
                    {row.metaMatch?.post}
                    {row.metaMatch && row.meta ? ` · ${row.meta}` : row.meta}
                  </Text>
                </View>
              ) : null}
            </>
          );
        }}
      </View>

      {() =>
        props.row.openCountLabel ? (
          <Text class="shrink-0 text-(--text-label) text-fg-subtle">
            {props.row.openCountLabel}
          </Text>
        ) : null
      }

      {() => {
        const mark = resolveMark(props.row.statusDot);
        return mark ? <StateMark state={mark} /> : null;
      }}

      {() =>
        // Keys say as well that it is a Command.
        props.row.kindLabel && !props.row.kbd ? (
          <Text class="shrink-0 text-(--text-label) text-fg-subtle">{props.row.kindLabel}</Text>
        ) : null
      }

      {() => {
        const kbdText = props.switchingKbd ? "⌘P" : (props.row.kbd ?? "");
        return kbdText ? <KeyCaps keys={keysOf(kbdText)} /> : null;
      }}
    </View>
  );
}
