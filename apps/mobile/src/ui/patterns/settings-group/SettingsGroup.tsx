// Settings group: title / HIG section caption + card rows + group footer.
// Automatically marks the last row so SettingsRow handles inner divider borders.
import { Children, cloneElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { Text, View, type StyleProp, type ViewStyle } from "react-native";

import { Card } from "../../primitives/card/Card.tsx";
import { SettingsRow, type SettingsRowProps } from "../settings-row/SettingsRow.tsx";

interface SettingsGroupProps {
  title?: ReactNode;
  caption?: string;
  /** What is true of the whole group, between the caption and the card. */
  note?: ReactNode;
  footer?: string;
  children: ReactNode;
  fill?: boolean;
  /** The group stands on a sheet. */
  onSheet?: boolean;
  style?: StyleProp<ViewStyle>;
}

function isSettingsRow(child: ReactNode): child is ReactElement<SettingsRowProps> {
  return isValidElement<SettingsRowProps>(child) && child.type === SettingsRow;
}

export function SettingsGroup({
  title,
  caption,
  note,
  footer,
  children,
  fill = false,
  onSheet = false,
  style,
}: SettingsGroupProps) {
  const childArray = Children.toArray(children);
  const lastRowIndex = childArray.findLastIndex(isSettingsRow);
  const rows = childArray.map((child, index) => {
    if (!isSettingsRow(child)) return child;
    return cloneElement(child, { last: child.props.last ?? index === lastRowIndex });
  });

  return (
    <View className={fill ? "flex-1" : ""} style={style}>
      {title !== undefined && title !== null && (
        <Text className="mb-2 px-4 text-title font-semibold text-fg">{title}</Text>
      )}
      {caption !== undefined && (
        <Text className="mb-[7px] px-1 text-label font-semibold text-fg-muted">{caption}</Text>
      )}
      {note}
      <Card
        pad="none"
        radius={onSheet ? "list" : "grouped"}
        onSheet={onSheet}
        className={fill ? "flex-1 overflow-hidden" : "overflow-hidden"}
      >
        {rows}
      </Card>
      {footer !== undefined && (
        <Text className="mt-[6px] px-1 text-label text-fg-subtle">{footer}</Text>
      )}
    </View>
  );
}
