// Hero block: tinted icon tile + title + body stacked vertically. Use `ListEmpty` for list empty states.
import type { ReactNode } from "react";
import { Text, View } from "react-native";

import type { ThemeColorKey } from "../../../platform/theme/palette.ts";
import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import type { IconName } from "../../foundation/iconName.ts";
import { Icon } from "../icon/Icon.tsx";

/**
 * `tone` determines the tile background and icon color:
 * - `destructive` -- dangerous / irreversible actions;
 * - `success` -- success confirmation (`status-done`);
 * - `accent` -- informational prompt (brand accent);
 * - `warning` -- needs attention (`status-attention` amber, e.g. pending approval);
 * - `neutral` -- empty / placeholder state (`fill-faint` background, only on page canvas).
 */
export type IconHeroTone = "success" | "destructive" | "accent" | "warning" | "neutral";

/**
 * Size presets: `sm` = 44 tile, `md` = 56 tile (default), `lg` = 56 tile + headline title.
 */
export type IconHeroSize = "sm" | "md" | "lg";

const TONE_STYLE: Record<IconHeroTone, { readonly bg: string; readonly iconColor: ThemeColorKey }> =
  {
    destructive: { bg: "bg-danger/10", iconColor: "danger" },
    success: { bg: "bg-status-done/10", iconColor: "statusDone" },
    accent: { bg: "bg-accent/10", iconColor: "accent" },
    warning: { bg: "bg-status-attention/10", iconColor: "statusAttention" },
    neutral: { bg: "bg-fill-faint", iconColor: "fgSubtle" },
  };

const SIZE_STYLE: Record<
  IconHeroSize,
  {
    readonly tile: string;
    readonly icon: number;
    readonly title: string;
    readonly tileGap: string;
    readonly bodyGap: string;
  }
> = {
  sm: {
    tile: "h-11 w-11 rounded-lg",
    icon: 22,
    title: "text-title",
    tileGap: "mb-3",
    bodyGap: "mt-1.5",
  },
  md: {
    tile: "h-14 w-14 rounded-card",
    icon: 26,
    title: "text-title",
    tileGap: "mb-3.5",
    bodyGap: "mt-1.5",
  },
  lg: {
    tile: "h-14 w-14 rounded-card",
    icon: 26,
    title: "text-headline",
    tileGap: "mb-4",
    bodyGap: "mt-2.5",
  },
};

interface IconHeroProps {
  readonly icon: IconName;
  readonly tone: IconHeroTone;
  readonly size?: IconHeroSize;
  /** Title (screen-reader header role); optional when the sheet header already has a title. */
  readonly title?: ReactNode;
  /** Metadata row between title and body, rendered as-is. */
  readonly meta?: ReactNode;
  /** Body content, wrapped in a muted `Text`. */
  readonly children?: ReactNode;
  readonly align?: "center" | "start";
  readonly testID?: string;
  /** Layout classes only (margin / width); do not override colors, font sizes, radius, or padding. */
  readonly className?: string;
}

export function IconHero({
  icon,
  tone,
  size = "md",
  title,
  meta,
  children,
  align = "center",
  testID,
  className,
}: IconHeroProps) {
  const colors = useThemeColors();
  const toneStyle = TONE_STYLE[tone];
  const sizeStyle = SIZE_STYLE[size];
  const centered = align === "center";
  const textAlign = centered ? "text-center" : "";
  return (
    <View
      testID={testID}
      className={`${centered ? "items-center" : "items-start"} ${className ?? ""}`}
    >
      <View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        className={`items-center justify-center ${sizeStyle.tileGap} ${sizeStyle.tile} ${toneStyle.bg}`}
      >
        <Icon name={icon} size={sizeStyle.icon} color={colors[toneStyle.iconColor]} />
      </View>
      {title !== undefined && (
        <Text
          accessibilityRole="header"
          className={`font-bold text-fg ${sizeStyle.title} ${textAlign}`}
        >
          {title}
        </Text>
      )}
      {meta !== undefined && <View className={title === undefined ? "" : "mt-3"}>{meta}</View>}
      {children !== undefined && (
        <Text
          className={`text-body font-normal leading-5 text-fg-muted ${textAlign} ${bodyGapOf(sizeStyle.bodyGap, title !== undefined, meta !== undefined)}`}
        >
          {children}
        </Text>
      )}
    </View>
  );
}

/** Top margin for body: 12 when preceded by meta, preset gap after title only, 0 when body is first. */
function bodyGapOf(afterTitle: string, hasTitle: boolean, hasMeta: boolean): string {
  if (hasMeta) return "mt-3";
  return hasTitle ? afterTitle : "";
}
