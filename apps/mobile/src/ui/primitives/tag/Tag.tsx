// Tinted badge for general status tones (success / warning / destructive / accent / neutral).
// success / warning map to status-done / status-attention; use StatusBadge for agent states.
import type { ReactNode } from "react";
import { Text, View } from "react-native";

export type TagTone = "neutral" | "accent" | "success" | "warning" | "destructive";

const TONE_BG: Record<TagTone, string> = {
  neutral: "bg-fill-regular",
  accent: "bg-fill-primary-dim",
  success: "bg-status-done/10",
  warning: "bg-status-attention/10",
  destructive: "bg-danger/10",
};
const TONE_TEXT: Record<TagTone, string> = {
  neutral: "text-fg-muted",
  accent: "text-fill-primary",
  success: "text-status-done",
  warning: "text-status-attention",
  destructive: "text-danger",
};

export function Tag({ children, tone = "neutral" }: { children: ReactNode; tone?: TagTone }) {
  return (
    <View className={`self-start rounded-xs px-1.5 py-0.5 ${TONE_BG[tone]}`}>
      <Text className={`text-caption font-medium leading-[14px] ${TONE_TEXT[tone]}`}>
        {children}
      </Text>
    </View>
  );
}
