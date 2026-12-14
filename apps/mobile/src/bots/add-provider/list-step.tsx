import {
  READINESS_DOT_CLASSES,
  type AddProviderListGroup,
  type AddProviderListRow,
} from "@sigo/model-access/headless";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { useThemeColors } from "../../platform/theme/useThemeColors.ts";
import { Icon } from "../../ui/index.ts";
import { ProviderMarkTile } from "./provider-marks.tsx";

const IOS_GROUP_LABELS: Readonly<Record<AddProviderListGroup["id"], string>> = {
  coding_plans: "Coding plans",
  api_keys: "API keys",
  self_hosted: "Self-hosted",
};

export interface AddProviderListStepProps {
  readonly computerName: string;
  readonly groups: readonly AddProviderListGroup[];
  readonly onSelectRow: (row: AddProviderListRow) => void;
}

/**
 * Step: `list` — grouped Coding plans, API keys, and Self-hosted picker (`IOSAddProvider`).
 */
export function AddProviderListStep({
  computerName,
  groups,
  onSelectRow,
}: AddProviderListStepProps) {
  const colors = useThemeColors();

  return (
    <View testID="add-provider-list" className="gap-3.5">
      <Text className="px-1 text-body text-fg-muted">
        {`Connect a model on ${computerName}. Keys go to that computer through Sigo’s secure channel, never to Sigo’s servers.`}
      </Text>
      {groups.map((group) => {
        const heading = IOS_GROUP_LABELS[group.id];
        return (
          <View key={group.id} className="gap-1.5">
            <Text
              accessibilityRole="header"
              className="px-1 text-label font-semibold text-fg-muted"
            >
              {heading}
            </Text>
            <View className="overflow-hidden rounded-grouped bg-surface-card">
              {group.rows.map((row, index) => {
                const rowLabel = row.status
                  ? `${row.name}, ${row.description}, ${row.status.label}`
                  : `${row.name}, ${row.description}`;
                return (
                  <Pressable
                    key={`${row.kind}:${row.id}`}
                    testID={`add-provider-row-${row.id}`}
                    accessibilityRole="button"
                    accessibilityLabel={rowLabel}
                    onPress={() => onSelectRow(row)}
                    style={[
                      styles.row,
                      index > 0 && {
                        borderTopWidth: StyleSheet.hairlineWidth,
                        borderTopColor: colors.lineHair,
                      },
                    ]}
                  >
                    <ProviderMarkTile markId={row.markId} label={row.name} decorative />
                    <View className="min-w-0 flex-1">
                      <Text className="text-title text-fg">{row.name}</Text>
                      <Text numberOfLines={1} className="text-label text-fg-muted">
                        {row.description}
                      </Text>
                    </View>
                    {row.status && (
                      <View
                        accessibilityLabel={row.status.label}
                        className={`size-2 shrink-0 rounded-full ${READINESS_DOT_CLASSES[row.status.tone]}`}
                      />
                    )}
                    <Icon
                      accessible={false}
                      name="chevron-forward"
                      size={14}
                      color={colors.fgSubtle}
                    />
                  </Pressable>
                );
              })}
            </View>
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    minHeight: 56,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 7,
  },
});
