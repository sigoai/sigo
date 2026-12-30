import type { ReactNode } from "react";
import { StyleSheet, useWindowDimensions, View } from "react-native";

import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { COLUMN_WIDTH } from "../ui/index.ts";

/** The list and what is open beside it (boards IPadSplit and DuoOpen), on one ground with a line between them. */
export function SplitShell({
  listWidth,
  listHidden,
  list,
  detail,
}: {
  readonly listWidth: number;
  readonly listHidden: boolean;
  readonly list: ReactNode;
  readonly detail: ReactNode;
}) {
  const colors = useThemeColors();
  const { width } = useWindowDimensions();
  return (
    <View style={[styles.row, { backgroundColor: colors.surfaceCanvas }]}>
      {/* A hidden list stays mounted: it reads the computers, and it is where it was when it comes back. */}
      <View
        testID="split-sidebar"
        style={
          listHidden
            ? styles.hidden
            : [styles.list, { width: listWidth, borderRightColor: colors.line }]
        }
      >
        <COLUMN_WIDTH value={listWidth}>{list}</COLUMN_WIDTH>
      </View>
      <View testID="split-detail" style={styles.fill}>
        <COLUMN_WIDTH value={listHidden ? width : width - listWidth}>{detail}</COLUMN_WIDTH>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flex: 1, flexDirection: "row" },
  fill: { flex: 1 },
  hidden: { display: "none" },
  list: { borderRightWidth: StyleSheet.hairlineWidth },
});
