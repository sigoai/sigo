import { Text, type JSX } from "nsh";
import { Button as NshButton } from "nsh/base";

import { Icon, type IconName, type IconSize, type IconTone } from "./Icon.tsx";

/** `link` reads as text inside a sentence or footer: no fill, height or padding of its own. */
export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger" | "link";
export type ButtonSize = "sm" | "md" | "lg";

export interface ButtonProps {
  variant?: ButtonVariant;
  size?: ButtonSize;
  disabled?: boolean;
  selected?: boolean;
  icon?: IconName;
  trailingIcon?: IconName;
  label?: string;
  children?: JSX.Element;
  class?: string;
  accessibilityLabel?: string;
  tooltip?: JSX.Element;
  testID?: string;
  onPress?: () => void;
}

const VARIANT_CLASSES: Readonly<Record<ButtonVariant, string>> = {
  primary:
    "bg-fill-primary text-fg-on-primary hover:opacity-90 active:opacity-80 disabled:opacity-45",
  secondary:
    "bg-surface-card border border-line text-fg hover:bg-fill-hover active:bg-fill-selected disabled:opacity-45",
  ghost: "bg-transparent text-fg hover:bg-fill-hover active:bg-fill-selected disabled:opacity-45",
  danger: "bg-danger text-fg-on-danger hover:opacity-90 active:opacity-80 disabled:opacity-45",
  link: "bg-transparent text-accent hover:opacity-90 disabled:opacity-45",
};

const SIZE_CLASSES: Readonly<Record<ButtonSize, string>> = {
  sm: "h-[26px] px-2 gap-1 text-(--text-body-sm) rounded-(--radius-inner)",
  md: "h-[32px] px-3 gap-1.5 text-(--text-body) rounded-(--radius-row)",
  lg: "h-[38px] px-4 gap-2 text-(--text-body-lg) rounded-(--radius-card)",
};

const LINK_SIZE_CLASSES: Readonly<Record<ButtonSize, string>> = {
  sm: "gap-1 text-(--text-body-sm) rounded-(--radius-inner)",
  md: "gap-1.5 text-(--text-body) rounded-(--radius-inner)",
  lg: "gap-2 text-(--text-body-lg) rounded-(--radius-inner)",
};

const ICON_SIZE_BY_BUTTON: Readonly<Record<ButtonSize, IconSize>> = {
  sm: "xs",
  md: "sm",
  lg: "md",
};

const ICON_TONE_BY_VARIANT: Readonly<Record<ButtonVariant, IconTone>> = {
  primary: "on-primary",
  secondary: "default",
  ghost: "muted",
  danger: "on-primary",
  link: "accent",
};

/**
 * Semantic desktop button primitive with squircle corners and system arrow cursor.
 */
export function Button(props: ButtonProps) {
  const variant = () => props.variant ?? "secondary";
  const size = () => props.size ?? "md";
  const classes = () => {
    const base =
      "flex-row items-center justify-center corner-squircle cursor-default select-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-line-focus";
    const sizes = variant() === "link" ? LINK_SIZE_CLASSES : SIZE_CLASSES;
    const parts = [base, VARIANT_CLASSES[variant()], sizes[size()]];
    if (props.class) parts.push(props.class);
    return parts.join(" ");
  };

  return (
    <NshButton
      class={classes()}
      {...(props.disabled !== undefined && { disabled: props.disabled })}
      {...(props.selected !== undefined && { selected: props.selected })}
      {...(props.accessibilityLabel !== undefined && {
        accessibilityLabel: props.accessibilityLabel,
      })}
      {...(props.tooltip !== undefined && { tooltip: props.tooltip })}
      {...(props.testID !== undefined && { testID: props.testID })}
      {...(props.onPress !== undefined && { onPress: props.onPress })}
    >
      {props.icon !== undefined ? (
        <Icon
          name={props.icon}
          size={ICON_SIZE_BY_BUTTON[size()]}
          tone={ICON_TONE_BY_VARIANT[variant()]}
        />
      ) : null}
      {props.label !== undefined ? (
        <Text class={variant() === "link" ? "underline select-none" : "select-none"}>
          {props.label}
        </Text>
      ) : null}
      {props.children}
      {props.trailingIcon !== undefined ? (
        <Icon
          name={props.trailingIcon}
          size={ICON_SIZE_BY_BUTTON[size()]}
          tone={ICON_TONE_BY_VARIANT[variant()]}
        />
      ) : null}
    </NshButton>
  );
}

export interface IconButtonProps {
  icon: IconName;
  variant?: "ghost" | "secondary" | "danger";
  size?: ButtonSize;
  tone?: IconTone;
  disabled?: boolean;
  selected?: boolean;
  /** Toggle-button state exposed as `aria-pressed` for screen readers. */
  pressed?: boolean;
  accessibilityLabel: string;
  tooltip?: JSX.Element;
  class?: string;
  testID?: string;
  onFocus?: () => void;
  onPress?: () => void;
}

const ICON_BUTTON_SIZE: Readonly<Record<ButtonSize, string>> = {
  sm: "w-[24px] h-[24px] rounded-(--radius-inner)",
  md: "w-[28px] h-[28px] rounded-(--radius-row)",
  lg: "w-[34px] h-[34px] rounded-(--radius-card)",
};

/**
 * Square semantic icon-only button with required accessibility label.
 */
export function IconButton(props: IconButtonProps) {
  const variant = () => props.variant ?? "ghost";
  const size = () => props.size ?? "md";
  const classes = () => {
    const base =
      "items-center justify-center corner-squircle cursor-default select-none focus-visible:outline-2 focus-visible:outline-line-focus";
    const parts = [base, VARIANT_CLASSES[variant()], ICON_BUTTON_SIZE[size()]];
    if (props.class) parts.push(props.class);
    return parts.join(" ");
  };

  return (
    <NshButton
      class={classes()}
      accessibilityLabel={props.accessibilityLabel}
      {...(props.disabled !== undefined && { disabled: props.disabled })}
      {...(props.selected !== undefined && { selected: props.selected })}
      {...(props.pressed !== undefined && { accessibilityState: { pressed: props.pressed } })}
      {...(props.tooltip !== undefined && { tooltip: props.tooltip })}
      {...(props.testID !== undefined && { testID: props.testID })}
      {...(props.onFocus !== undefined && { onFocus: props.onFocus })}
      {...(props.onPress !== undefined && { onPress: props.onPress })}
    >
      <Icon
        name={props.icon}
        size={ICON_SIZE_BY_BUTTON[size()]}
        tone={props.tone ?? (variant() === "danger" ? "on-primary" : "muted")}
      />
    </NshButton>
  );
}

export interface ExternalLinkProps {
  label: string;
  trailingIcon?: IconName;
  disabled?: boolean;
  accessibilityLabel?: string;
  class?: string;
  testID?: string;
  onPress?: () => void;
}

/**
 * External link control. Per macOS desktop cursor discipline, external links are the only
 * interactive text controls that use a pointer cursor. The label is underlined at rest, because
 * the accent has no hue and color alone no longer says "link" (Decision 0176).
 */
export function ExternalLink(props: ExternalLinkProps) {
  const classes = () => {
    const base =
      "flex-row items-center gap-1 text-accent cursor-pointer select-none focus-visible:outline-2 focus-visible:outline-line-focus";
    return props.class ? `${base} ${props.class}` : base;
  };

  return (
    <NshButton
      role="link"
      class={classes()}
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      {...(props.disabled !== undefined && { disabled: props.disabled })}
      {...(props.testID !== undefined && { testID: props.testID })}
      {...(props.onPress !== undefined && { onPress: props.onPress })}
    >
      <Text class="text-accent text-(--text-body-sm) underline select-none">{props.label}</Text>
      {props.trailingIcon !== undefined ? (
        <Icon name={props.trailingIcon} size="xs" tone="accent" />
      ) : null}
    </NshButton>
  );
}
