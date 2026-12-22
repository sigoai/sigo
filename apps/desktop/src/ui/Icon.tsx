import { Image } from "nsh";

import { getIconAsset, type IconName } from "./icon-catalog.ts";

export type { IconName } from "./icon-catalog.ts";

export type IconSize = "xs" | "sm" | "md" | "lg" | "xl";

export type IconTone =
  | "default"
  | "muted"
  | "subtle"
  | "accent"
  | "danger"
  | "attention"
  | "done"
  | "on-primary"
  | "on-accent";

export interface IconProps {
  name: IconName;
  size?: IconSize;
  tone?: IconTone;
  class?: string;
  accessibilityLabel?: string;
  testID?: string;
}

const SIZE_CLASSES: Readonly<Record<IconSize, string>> = {
  xs: "w-3 h-3",
  sm: "w-3.5 h-3.5",
  md: "w-4 h-4",
  lg: "w-5 h-5",
  xl: "w-7 h-7",
};

const TONE_CLASSES: Readonly<Record<IconTone, string>> = {
  default: "tint-fg",
  muted: "tint-fg-muted",
  subtle: "tint-fg-subtle",
  accent: "tint-accent",
  danger: "tint-danger",
  attention: "tint-status-attention",
  done: "tint-status-done",
  "on-primary": "tint-fg-on-primary",
  "on-accent": "tint-fg-on-accent",
};

/**
 * Vector UI icon primitive backed by in-repo Lucide SVGs.
 * Recolors natively across light and dark themes via NSH `tint-*` semantic classes.
 */
export function Icon(props: IconProps) {
  const classes = () => {
    const size = SIZE_CLASSES[props.size ?? "md"];
    const tone = TONE_CLASSES[props.tone ?? "default"];
    return props.class ? `shrink-0 ${size} ${tone} ${props.class}` : `shrink-0 ${size} ${tone}`;
  };

  return (
    <Image
      src={getIconAsset(props.name)}
      class={classes()}
      accessible={props.accessibilityLabel !== undefined}
      {...(props.accessibilityLabel !== undefined && {
        accessibilityLabel: props.accessibilityLabel,
        role: "image" as const,
      })}
      {...(props.testID !== undefined && { testID: props.testID })}
    />
  );
}
