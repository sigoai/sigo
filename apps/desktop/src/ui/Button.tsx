import { type JSX, signal, Text, type ViewRef } from "nsh";
import { Button as NshButton } from "nsh/base";

import { AttentionDot } from "./AttentionDot.tsx";
import { Icon, type IconName, type IconSize, type IconTone } from "./Icon.tsx";

/** `link` reads as text inside a sentence or notice: no fill, height or padding of its own. */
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
  secondary: "bg-fill-regular text-fg hover:bg-fill-strong active:opacity-80 disabled:opacity-45",
  ghost: "bg-transparent text-fg hover:bg-fill-hover active:bg-fill-selected disabled:opacity-45",
  danger: "bg-danger text-fg-on-danger hover:opacity-90 active:opacity-80 disabled:opacity-45",
  link: "bg-transparent text-accent hover:opacity-90 disabled:opacity-45",
};

const SIZE_CLASSES: Readonly<Record<ButtonSize, string>> = {
  sm: "h-[28px] px-3 gap-1 text-(--text-label) rounded-(--radius-row)",
  md: "h-[32px] px-3 gap-1.5 text-(--text-body) rounded-(--radius-row)",
  lg: "h-[38px] px-4 gap-2 text-(--text-body-lg) rounded-(--radius-card)",
};

const LINK_SIZE_CLASSES: Readonly<Record<ButtonSize, string>> = {
  sm: "gap-1 text-(--text-label) rounded-(--radius-inner)",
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
      "flex-row items-center justify-center font-medium corner-squircle cursor-default select-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-line-focus";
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

const CAPSULE_TONES = {
  primary: "bg-fill-primary text-fg-on-primary hover:opacity-90 active:opacity-80",
  raised: "bg-surface-popover text-fg shadow-sm hover:opacity-90 active:opacity-80",
  filled: "bg-fill-regular text-fg hover:bg-fill-strong active:opacity-80",
  quiet: "bg-transparent text-fg-muted hover:bg-fill-hover hover:text-fg active:bg-fill-selected",
  quietDanger: "bg-transparent text-danger hover:bg-fill-hover active:bg-fill-selected",
  danger: "bg-danger text-fg-on-danger hover:opacity-90 active:opacity-80",
  waiting: "bg-fill-regular text-fg-disabled",
} as const;

const CAPSULE_SIZES = {
  sm: { box: "h-[28px] px-3 gap-1.5", label: "text-(--text-label)", keys: "text-(--text-caption)" },
  lg: { box: "h-[32px] px-3.5 gap-2", label: "text-(--text-body)", keys: "text-(--text-label)" },
} as const;

export interface CapsuleButtonProps {
  /**
   * `primary` is the one thing a card asks for, `raised` and `filled` another answer (on a pane
   * and on a card of its own), `quiet` the way out, `danger` what cannot be undone,
   * `quietDanger` what asks before it does that, and `waiting` the one that needs a field first.
   */
  readonly tone?: keyof typeof CAPSULE_TONES;
  /** `sm` (28px) in a pane, a row and a notice, `lg` (32px) on an empty page and in a dialog. */
  readonly size?: keyof typeof CAPSULE_SIZES;
  readonly label: string;
  /** Key that does the same, shown after the label. */
  readonly keys?: string;
  /** The red mark: it leads to something that needs you. */
  readonly needsYou?: boolean;
  /** A 16px mark before the label, such as the one of an agent. */
  readonly mark?: () => JSX.Element;
  readonly disabled?: boolean;
  /** Says what it does while it works. It keeps its size and does nothing when pressed. */
  readonly busy?: string | undefined;
  readonly accessibilityLabel?: string;
  readonly testID?: string;
  readonly ref?: (view: ViewRef) => void;
  readonly onPress: () => void;
}

/** Round button of a message in a pane and of an empty page (`PaneCard`, `DeskShell`). */
export function CapsuleButton(props: CapsuleButtonProps) {
  const size = () => CAPSULE_SIZES[props.size ?? "sm"];
  const idleWidth = signal(0);
  return (
    <NshButton
      class={`shrink-0 flex-row items-center justify-center ${size().box} rounded-(--radius-capsule) cursor-default select-none focus-visible:outline-2 focus-visible:outline-line-focus ${props.tone === "waiting" ? "" : "disabled:opacity-45"} ${CAPSULE_TONES[props.tone ?? "raised"]}`}
      style={props.busy ? { minWidth: idleWidth() } : {}}
      disabled={props.disabled ?? false}
      accessibilityLabel={props.busy ?? props.accessibilityLabel ?? props.label}
      accessibilityState={{ busy: Boolean(props.busy) }}
      onLayout={(event) => {
        if (!props.busy) idleWidth.set(event.bounds.size.width);
      }}
      {...(props.testID !== undefined && { testID: props.testID })}
      {...(props.ref !== undefined && { ref: props.ref })}
      onPress={() => {
        if (!props.busy) props.onPress();
      }}
    >
      {props.needsYou ? <AttentionDot /> : null}
      {props.mark?.()}
      {() =>
        props.busy ? (
          <Icon
            name="loader-2"
            size="sm"
            tone={props.tone === "primary" || props.tone === "danger" ? "on-primary" : "muted"}
            class="animate-spin"
          />
        ) : null
      }
      <Text class={`${size().label} font-medium select-none`}>{props.busy ?? props.label}</Text>
      {() =>
        props.keys && !props.busy && props.tone !== "waiting" ? (
          <Text class={`${size().keys} opacity-60 select-none`}>{props.keys}</Text>
        ) : null
      }
    </NshButton>
  );
}

export interface IconButtonProps {
  icon: IconName;
  variant?: "ghost" | "secondary" | "danger";
  size?: ButtonSize;
  /** Icon size when it differs from the button's own, such as 16px tools in a 28px button. */
  iconSize?: IconSize;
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
        size={props.iconSize ?? ICON_SIZE_BY_BUTTON[size()]}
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
