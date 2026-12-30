// Sheet header: centered title with one action slot on each side.
// Leading slot: onBack > cancel (X) > default close (X). Trailing slot: done (checkmark) > right > rightIcon.
// On iOS 26+ buttons use system glass circles; older iOS / Android keep the same structure with solid circular icon buttons.
// Inside a native sheet, the header is published to the native header slot (floating above content), leaving a same-height spacer here.
import { useLayoutEffect, type ReactNode } from "react";
import { Platform, Pressable, Text, View } from "react-native";

import { iosMetrics } from "../../../platform/theme/shape.generated.ts";
import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import type { IconName } from "../../foundation/iconName.ts";
import { supportsLiquidGlass } from "../../foundation/liquidGlass.ts";
import { SHEET_HEADER_HEIGHT_PX } from "../../infra/sheet/nativeSheetMetrics.ts";
import { useSheetScope } from "../../infra/sheet/sheetScope.ts";
import { GlassIconButton } from "../../primitives/glass-icon-button/GlassIconButton.tsx";
import { Icon } from "../../primitives/icon/Icon.tsx";
import { BackButton } from "../back-button/BackButton.tsx";

export interface SheetHeaderAction {
  readonly label: string;
  readonly onPress: () => void;
  readonly testID?: string | undefined;
}

export interface SheetHeaderIconAction extends SheetHeaderAction {
  readonly icon: IconName;
}

interface SheetHeaderProps {
  readonly title: ReactNode;
  readonly titleView?: ReactNode;
  readonly titleTestID?: string | undefined;
  readonly right?: ReactNode;
  readonly rightIcon?: SheetHeaderIconAction;
  readonly onBack?: () => void;
  readonly cancel?: SheetHeaderAction;
  readonly done?: SheetHeaderAction;
  readonly doneDisabled?: boolean;
  readonly close?: boolean;
}

export function SheetHeader(props: SheetHeaderProps) {
  const scope = useSheetScope();
  const publish = scope?.publishHeader;
  useLayoutEffect(() => publish?.(<SheetHeaderBar {...props} />), [publish, props]);
  if (scope === null) return <SheetHeaderBar {...props} />;
  return <View style={{ height: SHEET_HEADER_HEIGHT_PX + scope.grabberRoom }} />;
}

function SheetHeaderBar({
  title,
  titleView,
  titleTestID,
  right,
  rightIcon,
  onBack,
  cancel,
  done,
  doneDisabled = false,
  close = true,
}: SheetHeaderProps) {
  const sheet = useSheetScope();
  const room = sheet?.grabberRoom ?? 0;

  let leading: ReactNode = null;
  if (onBack !== undefined) leading = <BackButton testID="back-sheet-arrow" onPress={onBack} />;
  else if (cancel !== undefined)
    leading = (
      <BarButton
        icon="close"
        accessibilityLabel={cancel.label}
        onPress={cancel.onPress}
        testID={cancel.testID}
      />
    );
  else if (close)
    leading = (
      <BarButton
        icon="close"
        accessibilityLabel="Close"
        onPress={() => sheet?.cancel()}
        testID="sheet-header-close"
      />
    );

  let trailing: ReactNode = null;
  if (done !== undefined)
    trailing = (
      <BarButton
        icon="checkmark"
        prominent
        accessibilityLabel={done.label}
        onPress={done.onPress}
        disabled={doneDisabled}
        testID={done.testID}
      />
    );
  else if (right != null) trailing = right;
  else if (rightIcon !== undefined)
    trailing = (
      <BarButton
        icon={rightIcon.icon}
        accessibilityLabel={rightIcon.label}
        onPress={rightIcon.onPress}
        testID={rightIcon.testID}
      />
    );

  return (
    <View
      className="flex-row items-center gap-[8px] px-4 pb-[8px]"
      style={{ height: SHEET_HEADER_HEIGHT_PX + room, paddingTop: 12 + room }}
    >
      <View className="min-h-[44px] min-w-[44px] flex-1 flex-row items-center justify-start">
        {leading}
      </View>
      {titleView === undefined ? (
        <Text
          testID={titleTestID}
          accessibilityRole="header"
          numberOfLines={1}
          // The bar has one height, so its title grows as far as that lets it.
          maxFontSizeMultiplier={1.4}
          className="shrink text-center text-title font-semibold text-fg"
        >
          {title}
        </Text>
      ) : (
        <View testID={titleTestID} className="min-w-0 shrink flex-row justify-center">
          {titleView}
        </View>
      )}
      <View className="min-h-[44px] min-w-[44px] flex-1 flex-row items-center justify-end">
        {trailing}
      </View>
    </View>
  );
}

const FALLBACK_SIZE = 36;
const FALLBACK_HIT_SLOP = (iosMetrics["hit-target"] - FALLBACK_SIZE) / 2;

function BarButton({
  icon,
  prominent = false,
  accessibilityLabel,
  onPress,
  disabled = false,
  testID,
}: {
  readonly icon: IconName;
  readonly prominent?: boolean;
  readonly accessibilityLabel: string;
  readonly onPress: () => void;
  readonly disabled?: boolean;
  readonly testID?: string | undefined;
}) {
  const colors = useThemeColors();
  if (supportsLiquidGlass(Platform))
    return (
      <GlassIconButton
        name={icon}
        variant={prominent ? "prominent" : "glass"}
        accessibilityLabel={accessibilityLabel}
        onPress={onPress}
        disabled={disabled}
        testID={testID}
      />
    );
  const filled = prominent && !disabled;
  const iconColor = disabled ? colors.fgDisabled : prominent ? colors.fgOnPrimary : colors.fg;
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={disabled ? { disabled: true } : undefined}
      disabled={disabled}
      onPress={onPress}
      hitSlop={FALLBACK_HIT_SLOP}
      className={`h-[36px] w-[36px] items-center justify-center rounded-full ${filled ? "bg-fill-primary active:opacity-80" : "bg-fill-strong active:bg-fill-regular"}`}
    >
      <Icon name={icon} size={18} color={iconColor} />
    </Pressable>
  );
}
