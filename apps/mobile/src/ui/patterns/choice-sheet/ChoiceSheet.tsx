// Single-select bottom sheet: option list with a checkmark on the current choice; omitting `value` renders an action list (no selection state).
// Only fires callbacks without closing itself -- dismissal belongs to the container (selection may be rejected by domain invariants).
import { Fragment, type ReactNode } from "react";
import { Pressable, Text, useWindowDimensions, View } from "react-native";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import type { IconName } from "../../foundation/iconName.ts";
import { toneClass, type TextTone } from "../../foundation/toneClass.ts";
import { sheetBodyListMaxHeight } from "../../infra/sheet/nativeSheetMetrics.ts";
import { SheetScrollView } from "../../infra/sheet/SheetScrollView.tsx";
import { Divider } from "../../primitives/divider/Divider.tsx";
import { Icon } from "../../primitives/icon/Icon.tsx";
import { SheetHeader } from "../sheet-header/SheetHeader.tsx";

export interface ChoiceOption<T extends string> {
  readonly value: T;
  readonly label: string;
  readonly description?: string;
  /** Short metadata shown to the right of the label. */
  readonly detail?: string;
  readonly icon?: IconName;
  readonly separatorBefore?: boolean;
  /** Overrides the derived `${testID}-${value}`. */
  readonly testID?: string;
  /** Semantic tone; `destructive` indicates a destructive action. */
  readonly tone?: Extract<TextTone, "destructive">;
}

interface ChoiceSheetProps<T extends string> {
  readonly title: ReactNode;
  readonly options: ReadonlyArray<ChoiceOption<T>>;
  /** Selected value; omit to render an action list (rows use menuitem role with no checkmark or selected state). */
  readonly value?: T;
  readonly onSelect: (value: T) => void;
  readonly testID: string;
  readonly headerRight?: ReactNode;
  readonly footer?: ReactNode;
  /** Optional content before the action rows, within the same scroll area. */
  readonly beforeOptions?: ReactNode;
}

export function ChoiceSheet<T extends string>({
  title,
  options,
  value,
  onSelect,
  testID,
  headerRight,
  footer,
  beforeOptions,
}: ChoiceSheetProps<T>) {
  const colors = useThemeColors();
  const { height } = useWindowDimensions();
  const listMaxHeight = sheetBodyListMaxHeight(height);
  const isActionList = value === undefined;

  return (
    <View testID={`${testID}-sheet`} accessibilityRole={isActionList ? "menu" : "radiogroup"}>
      <SheetHeader title={title} right={headerRight} />
      <SheetScrollView
        underHeader
        style={{ maxHeight: listMaxHeight }}
        contentContainerClassName="px-5"
      >
        {beforeOptions}
        {options.map((item) => {
          const selected = item.value === value;
          return (
            <Fragment key={item.value}>
              {item.separatorBefore && <Divider />}
              <Pressable
                testID={item.testID ?? `${testID}-${item.value}`}
                accessibilityRole={isActionList ? "menuitem" : "radio"}
                accessibilityState={isActionList ? undefined : { selected }}
                accessibilityLabel={item.detail ? `${item.label}, ${item.detail}` : item.label}
                accessibilityHint={item.description}
                onPress={() => onSelect(item.value)}
                className={
                  item.description === undefined
                    ? "flex-row items-center justify-between gap-3 py-3.5"
                    : "flex-row items-start justify-between gap-3 py-3.5"
                }
              >
                {item.icon && (
                  <Icon accessible={false} name={item.icon} size={18} color={colors.fg} />
                )}
                <View className="min-w-0 flex-1">
                  <Text
                    className={`text-title font-bold ${selected ? "text-fill-primary" : toneClass(item.tone)}`}
                  >
                    {item.label}
                  </Text>
                  {item.description !== undefined && (
                    <Text className="mt-0.5 text-label font-normal leading-relaxed text-fg-subtle">
                      {item.description}
                    </Text>
                  )}
                </View>
                {item.detail !== undefined && (
                  <Text
                    className="max-w-[45%] font-mono text-label text-fg-muted"
                    numberOfLines={1}
                    ellipsizeMode="head"
                  >
                    {item.detail}
                  </Text>
                )}
                {selected && <Icon name="checkmark" size={18} color={colors.fillPrimary} />}
              </Pressable>
            </Fragment>
          );
        })}
      </SheetScrollView>
      {footer !== undefined && (
        <Text className="px-5 pt-1.5 text-label font-normal leading-[18px] text-fg-subtle">
          {footer}
        </Text>
      )}
    </View>
  );
}
