// Filter chips (AndroidInbox board): a horizontally scrollable row of M3 filter chips with a checkmark on the selected
// chip. Under the native pinned top app bar (decision 0125) the row is the first content row and scrolls with the page.
import { ScrollView, StyleSheet } from "react-native";

import { Chip } from "../../primitives/chip/Chip.tsx";
/** Single filter chip. */
export interface FilterChipOption {
  readonly value: string;
  readonly label: string;
  readonly testID?: string;
}

export interface FilterChipsProps {
  readonly filter: {
    /** Accessibility label of the chip row, e.g. "Filter by computer". */
    readonly label: string;
    readonly options: readonly FilterChipOption[];
    readonly value: string;
    readonly onSelect: (value: string) => void;
  };
}

export function FilterChips({ filter }: FilterChipsProps) {
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      accessibilityLabel={filter.label}
      contentContainerStyle={styles.chips}
    >
      {filter.options.map(({ value, label, testID }) => {
        const on = value === filter.value;
        return (
          <Chip
            key={value}
            on={on}
            {...(on && { leftIcon: "checkmark" as const })}
            onPress={() => filter.onSelect(value)}
            {...(testID !== undefined && { testID })}
          >
            {label}
          </Chip>
        );
      })}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  chips: { gap: 8, paddingHorizontal: 16, paddingTop: 4, paddingBottom: 8 },
});
