import { Text, View } from "nsh";

import { Icon, type IconName, StatusBadgeDot, type DesktopStatusTone } from "../ui/index.ts";
import type { PaletteResultRowVm } from "./palette-types.ts";

export interface PaletteRowProps {
  readonly row: PaletteResultRowVm;
  readonly selected: boolean;
  readonly switchingKbd?: boolean;
  readonly onSelect: (row: PaletteResultRowVm) => void;
}

const TILE_BG_CLASSES: Readonly<Record<number, string>> = {
  1: "bg-tile-1",
  2: "bg-tile-2",
  3: "bg-tile-3",
  4: "bg-tile-4",
};

const TILE_FG_CLASSES: Readonly<Record<number, string>> = {
  1: "text-fg-on-tile-1",
  2: "text-fg-on-tile-2",
  3: "text-fg-on-tile-3",
  4: "text-fg-on-tile-4",
};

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

function resolveStatusTone(statusDot: string | null): DesktopStatusTone | undefined {
  if (statusDot === "attention" || statusDot === "error") return "attention";
  if (statusDot === "active") return "active";
  if (statusDot === "done") return "done";
  return undefined;
}

function resolveIconName(value: string): IconName {
  switch (value) {
    case "laptop":
    case "bot":
    case "globe":
    case "file":
    case "book-open":
    case "check-circle-2":
    case "command":
    case "settings":
    case "terminal":
    case "inbox":
    case "sparkles":
    case "target":
      return value;
    default:
      return "command";
  }
}

function PaletteLead(props: { readonly row: PaletteResultRowVm }) {
  return (
    <>
      {() => {
        const lead = props.row.lead;
        if (lead.kind === "label-dot") {
          const dotClass = LABEL_DOT_CLASSES[lead.value] ?? "bg-label-blue";
          return (
            <View class={`w-2 h-2 mx-[7px] shrink-0 rounded-(--radius-capsule) ${dotClass}`} />
          );
        }
        if (lead.kind === "tile") {
          const bg = TILE_BG_CLASSES[lead.tone] ?? "bg-tile-1";
          const fg = TILE_FG_CLASSES[lead.tone] ?? "text-fg-on-tile-1";
          return (
            <View
              class={`w-[22px] h-[22px] shrink-0 rounded-(--radius-inner) items-center justify-center ${bg}`}
            >
              <Text class={`text-(--text-label) font-semibold ${fg}`}>{lead.value}</Text>
            </View>
          );
        }
        return (
          <View class="w-[22px] h-[22px] shrink-0 rounded-(--radius-inner) bg-fill-regular items-center justify-center">
            <Icon name={resolveIconName(lead.value)} size="sm" tone="muted" />
          </View>
        );
      }}
    </>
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
      <PaletteLead row={props.row} />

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
                {row.title.pre ? (
                  <Text class={`text-(--text-body-lg) font-medium truncate ${titleColor}`}>
                    {row.title.pre}
                  </Text>
                ) : null}
                {row.title.hit ? (
                  <Text class="text-(--text-body-lg) font-semibold text-accent underline truncate">
                    {row.title.hit}
                  </Text>
                ) : null}
                {row.title.post ? (
                  <Text class={`text-(--text-body-lg) font-medium truncate ${titleColor}`}>
                    {row.title.post}
                  </Text>
                ) : null}
              </View>

              {hasMeta ? (
                <View class="flex-1 min-w-0 flex-row items-baseline overflow-hidden">
                  {row.metaMatch ? (
                    <View class="flex-row items-baseline shrink-0">
                      {row.metaMatch.pre ? (
                        <Text class="text-(--text-label) text-fg-muted truncate">
                          {row.metaMatch.pre}
                        </Text>
                      ) : null}
                      {row.metaMatch.hit ? (
                        <Text class="text-(--text-label) text-accent truncate">
                          {row.metaMatch.hit}
                        </Text>
                      ) : null}
                      {row.metaMatch.post ? (
                        <Text class="text-(--text-label) text-fg-muted truncate">
                          {row.metaMatch.post}
                        </Text>
                      ) : null}
                    </View>
                  ) : null}
                  {row.meta ? (
                    <Text class="text-(--text-label) text-fg-subtle truncate">
                      {row.metaMatch ? ` · ${row.meta}` : row.meta}
                    </Text>
                  ) : null}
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
        const statusTone = resolveStatusTone(props.row.statusDot);
        return statusTone ? (
          <StatusBadgeDot
            tone={statusTone}
            knockoutSurface="none"
            class="w-[6px] h-[6px] shrink-0"
          />
        ) : null;
      }}

      {() =>
        props.row.kindLabel ? (
          <Text class="shrink-0 text-(--text-label) text-fg-subtle">{props.row.kindLabel}</Text>
        ) : null
      }

      {() => {
        const kbdText = props.switchingKbd ? "⌘P" : (props.row.kbd ?? "");
        return kbdText ? (
          <View class="h-[20px] shrink-0 px-2 rounded-(--radius-capsule) bg-fill-regular items-center justify-center">
            <Text class="text-(--text-caption) text-fg-muted">{kbdText}</Text>
          </View>
        ) : null;
      }}
    </View>
  );
}
