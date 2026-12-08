// Tinted callout box: shared for risk, blocking, and neutral notes.
// Single-line red validation text under inputs uses FieldError; retryable read failures use StatePanel / DegradedNotice.
import type { ReactNode } from "react";
import { Text, View } from "react-native";

import type { ThemeColorKey } from "../../../platform/theme/palette.ts";
import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import type { IconName } from "../../foundation/iconName.ts";
import { Button } from "../../primitives/button/Button.tsx";
import { IconButton } from "../../primitives/icon-button/IconButton.tsx";
import { Icon } from "../../primitives/icon/Icon.tsx";

/** Tone determines background, text color, and icon together. */
export type CalloutTone = "destructive" | "warning" | "accent" | "neutral";
type CalloutSize = "sm" | "md";

export interface CalloutAction {
  readonly label: string;
  readonly onPress: () => void;
  readonly loading?: boolean | undefined;
  readonly testID?: string | undefined;
}

const TONE_STYLE: Record<
  CalloutTone,
  {
    readonly bg: string;
    readonly text: string;
    readonly icon: IconName;
    readonly iconColor: ThemeColorKey;
  }
> = {
  destructive: {
    bg: "bg-danger/10",
    text: "text-danger",
    icon: "alert-circle-outline",
    iconColor: "danger",
  },
  warning: {
    bg: "bg-status-attention/10",
    text: "text-status-attention",
    icon: "warning-outline",
    iconColor: "statusAttention",
  },
  accent: {
    bg: "bg-accent/10",
    text: "text-accent",
    icon: "information-circle-outline",
    iconColor: "accent",
  },
  neutral: {
    bg: "bg-fill-regular",
    text: "text-fg-muted",
    icon: "information-circle-outline",
    iconColor: "fgSubtle",
  },
};
const SIZE_TEXT: Record<CalloutSize, string> = {
  sm: "text-label",
  md: "text-body",
};
const SIZE_ICON_SLOT: Record<CalloutSize, string> = {
  sm: "h-4",
  md: "h-[18px]",
};

type CalloutDismissProps =
  | { readonly onDismiss?: undefined; readonly dismissLabel?: undefined }
  | { readonly onDismiss: () => void; readonly dismissLabel: string };

type CalloutProps = CalloutDismissProps & {
  readonly tone: CalloutTone;
  readonly title?: ReactNode;
  readonly children?: ReactNode;
  readonly footer?: ReactNode;
  readonly action?: CalloutAction;
  readonly size?: CalloutSize;
  readonly icon?: boolean;
  readonly align?: "start" | "center";
  /** Announce on mount (iOS alert role + Android polite live region). */
  readonly alert?: boolean;
  readonly testID?: string;
  readonly className?: string;
};

export function Callout({
  tone,
  title,
  children,
  footer,
  action,
  size = "sm",
  icon = true,
  align = "start",
  alert = false,
  onDismiss,
  dismissLabel,
  testID,
  className,
}: CalloutProps) {
  const colors = useThemeColors();
  const style = TONE_STYLE[tone];
  const text = `${SIZE_TEXT[size]} ${style.text} ${align === "center" ? "text-center" : ""}`;
  return (
    <View
      testID={testID}
      accessibilityRole={alert ? "alert" : undefined}
      accessibilityLiveRegion={alert ? "polite" : undefined}
      className={`flex-row items-start gap-2 rounded-card py-2.5 pl-3 ${onDismiss === undefined ? "pr-3" : "pr-1"} ${style.bg} ${className ?? ""}`}
    >
      {icon && (
        <View className={`justify-center ${SIZE_ICON_SLOT[size]}`}>
          <Icon name={style.icon} size={16} color={colors[style.iconColor]} />
        </View>
      )}
      <View className="min-w-0 flex-1">
        {title !== undefined && <Text className={`font-bold ${text}`}>{title}</Text>}
        {children !== undefined && (
          <Text className={`font-normal ${title === undefined ? "" : "mt-1"} ${text}`}>
            {children}
          </Text>
        )}
        {action === undefined ? (
          footer !== undefined && <View className="mt-1">{footer}</View>
        ) : (
          <View className="mt-1 flex-row items-center gap-2">
            <View className="min-w-0 flex-1">{footer}</View>
            <Button
              variant="secondary"
              size="small"
              loading={action.loading}
              testID={action.testID}
              onPress={action.onPress}
            >
              {action.label}
            </Button>
          </View>
        )}
      </View>
      {onDismiss !== undefined && (
        <View className="-my-1.5">
          <IconButton
            name="close"
            size={28}
            accessibilityLabel={dismissLabel}
            testID={testID === undefined ? undefined : `${testID}-dismiss`}
            onPress={onDismiss}
          />
        </View>
      )}
    </View>
  );
}
