import { Text, View } from "nsh";
import { Input } from "nsh/base";

import type { ShortcutSurfaceTokens } from "../shortcuts/index.ts";
import type {
  ItemAction,
  PaletteDisplayGroup,
  PaletteResult,
  QuickSwitchPhase,
} from "./palette-model.ts";

export interface PaletteResultsListProps {
  readonly groups: readonly PaletteDisplayGroup[];
  readonly activeRow: PaletteResult | undefined;
  readonly quickSwitchPhase: QuickSwitchPhase;
  readonly actionsOpen: boolean;
  readonly availableActions: readonly ItemAction[];
  readonly hintsLeft: readonly string[];
  readonly hintsRight: readonly string[];
  readonly tokens: ShortcutSurfaceTokens;
  readonly onSelectRow: (row: PaletteResult) => void;
  readonly onRunItemAction: (action: ItemAction, row: PaletteResult) => void;
}

export interface PaletteHeaderProps {
  readonly chips: readonly {
    readonly key: string;
    readonly label: string;
    readonly aria: string;
  }[];
  readonly query: string;
  readonly placeholder: string;
  readonly tokens: ShortcutSurfaceTokens;
  readonly onPopScope: () => void;
  readonly onQueryChange: (value: string) => void;
  readonly onSubmit: () => void;
  readonly onEscape: () => void;
}

export function PaletteHeader(props: PaletteHeaderProps) {
  const t = props.tokens;
  return (
    <View
      testID="command-palette-header"
      class="flex-row items-center gap-2 px-4 py-3"
      style={{ borderColor: t.lineHair, borderWidth: 1 }}
    >
      {props.chips.map((chip) => (
        <View
          testID={`palette-chip-${chip.label}`}
          role="button"
          accessibilityLabel={chip.aria}
          class="px-2 py-0.5"
          style={{ backgroundColor: t.fillSelected, borderRadius: t.radiusCapsule }}
          onPress={props.onPopScope}
        >
          <Text style={{ color: t.fg }}>{chip.label}</Text>
        </View>
      ))}
      <View class="flex-1">
        <Input
          value={props.query}
          placeholder={props.placeholder}
          autoFocus
          onChange={({ value }) => props.onQueryChange(value)}
          onSubmit={props.onSubmit}
          onKeyPress={({ key }) => {
            if (key === "Escape") props.onEscape();
          }}
        />
      </View>
    </View>
  );
}

/**
 * Renders the Command palette result groups, alternate Actions menu (`Cmd+K`), and footer hints
 * matching `DeskPalette.dc.html`.
 */
export function PaletteResultsList(props: PaletteResultsListProps) {
  const t = props.tokens;
  const activeId = props.activeRow?.id ?? "";

  return (
    <View class="gap-1">
      <View testID="command-palette-results" class="gap-1 p-2">
        {props.groups.length === 0 ? (
          <Text testID="command-palette-empty" role="status" style={{ color: t.fgMuted }}>
            No results found
          </Text>
        ) : (
          props.groups.map((group) => (
            <View class="gap-0.5">
              <Text testID={`palette-group-${group.label}`} style={{ color: t.fgSubtle }}>
                {group.label}
              </Text>
              {group.rows.map((row, rowIndex) => {
                const isSelected = row.id === activeId;
                const shortcutText =
                  props.quickSwitchPhase === "switching" && isSelected
                    ? "⌘P"
                    : rowIndex === 0 && group.shortcutLabel
                      ? group.shortcutLabel
                      : (row.item.accessories?.shortcut?.[0] ?? "");
                const metaText = row.current
                  ? `${row.item.subtitle ?? ""} · Current`.replace(/^ · /, "")
                  : (row.item.subtitle ?? "");
                return (
                  <View
                    testID={`palette-row-${row.id}`}
                    role="option"
                    class="flex-row items-center justify-between gap-2 px-3 py-2"
                    style={{
                      backgroundColor: isSelected ? t.fillSelected : "transparent",
                      borderRadius: t.radiusRow,
                    }}
                    onPress={() => props.onSelectRow(row)}
                  >
                    <View class="flex-row items-center gap-2 flex-1">
                      <Text style={{ color: t.fg }}>{row.item.title}</Text>
                      {metaText ? <Text style={{ color: t.fgSubtle }}>{metaText}</Text> : null}
                    </View>
                    <View class="flex-row items-center gap-2">
                      <Text style={{ color: t.fgSubtle }}>{row.kind}</Text>
                      {shortcutText ? (
                        <Text style={{ color: t.fgMuted }}>{shortcutText}</Text>
                      ) : null}
                    </View>
                  </View>
                );
              })}
            </View>
          ))
        )}
      </View>

      {props.actionsOpen && props.activeRow ? (
        <View
          testID="command-palette-actions"
          role="menu"
          accessibilityLabel={`Actions for ${props.activeRow.item.title}`}
          class="gap-1 p-2"
          style={{
            backgroundColor: t.surfaceFloat,
            borderColor: t.lineHair,
            borderWidth: 1,
            borderRadius: t.radiusCard,
          }}
        >
          <Text style={{ color: t.fgSubtle }}>{props.activeRow.item.title}</Text>
          {props.availableActions.map((act) => (
            <View
              role="menuitem"
              class="flex-row items-center justify-between px-2 py-1"
              style={{ borderRadius: t.radiusRow }}
              onPress={() => props.onRunItemAction(act, props.activeRow!)}
            >
              <Text style={{ color: t.fg }}>{act.title}</Text>
            </View>
          ))}
        </View>
      ) : null}

      <View
        testID="command-palette-footer"
        class="flex-row items-center justify-between px-4 py-2"
        style={{ borderColor: t.lineHair, borderWidth: 1 }}
      >
        <View class="flex-row items-center gap-3">
          {props.hintsLeft.map((hint) => (
            <Text style={{ color: t.fgSubtle }}>{hint}</Text>
          ))}
        </View>
        <View class="flex-row items-center gap-3">
          {props.hintsRight.map((hint) => (
            <Text style={{ color: t.fgSubtle }}>{hint}</Text>
          ))}
        </View>
      </View>
    </View>
  );
}
