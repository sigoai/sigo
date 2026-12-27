import { type Accessor, computed, Text, View } from "nsh";

import { SettingsMenuButton } from "../ui/index.ts";
import { type PaletteRange, paletteRangeMenu } from "./palette-range.ts";

/**
 * Which computers are searched, at the end of the search field (`DeskPalette.dc.html` `range`). It
 * is a choice only while the sidebar lists one computer.
 */
export function PaletteRangeButton(props: {
  readonly range: Accessor<PaletteRange | null>;
  readonly onEverywhere: (everywhere: boolean) => void;
}) {
  const shown = computed(() => props.range() !== null);
  const chooses = computed(() => Boolean(props.range()?.listed));
  const label = () => props.range()?.label ?? "";
  return (
    <>
      {() =>
        !shown() ? null : chooses() ? (
          <View class="shrink-0 max-w-[180px] pr-[9px]">
            <SettingsMenuButton
              testID="palette-range"
              label={label()}
              accessibilityLabel={`Search in: ${label()}`}
              menuId="palette-range"
              items={() => {
                const range = props.range();
                return range ? paletteRangeMenu(range, props.onEverywhere) : [];
              }}
            />
          </View>
        ) : (
          <Text
            testID="palette-range"
            class="shrink-0 text-(--text-body) text-fg-subtle select-none"
          >
            {label}
          </Text>
        )
      }
    </>
  );
}
