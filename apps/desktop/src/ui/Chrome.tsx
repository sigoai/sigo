import type { JSX } from "nsh";
import { Tab as NshTab, Tabs as NshTabs, TitleBar as NshTitleBar, type Axis } from "nsh/base";

/** One pane or page of the work area: a card on the ground with a hairline ring (decision 0168). */
export const CARD_CLASS =
  "rounded-(--radius-card) corner-squircle overflow-hidden border-[0.5px] border-line";

export type TitleBarVariant = "ground" | "transparent";

export interface TitleBarProps {
  variant?: TitleBarVariant;
  class?: string;
  accessibilityLabel?: string;
  testID?: string;
  children?: JSX.Element;
}

const TITLE_BAR_VARIANTS: Readonly<Record<TitleBarVariant, string>> = {
  ground: "bg-surface-ground",
  transparent: "bg-transparent",
};

/**
 * Fused desktop title bar wrapping `nsh/base` `TitleBar`.
 * Automatically reserves traffic-light space and keeps navigation text non-selectable.
 */
export function TitleBar(props: TitleBarProps) {
  const classes = () => {
    const variant = TITLE_BAR_VARIANTS[props.variant ?? "ground"];
    const base = `h-[44px] flex-row items-center select-none ${variant}`;
    return props.class ? `${base} ${props.class}` : base;
  };

  return (
    <NshTitleBar
      class={classes()}
      {...(props.accessibilityLabel !== undefined && {
        accessibilityLabel: props.accessibilityLabel,
      })}
      {...(props.testID !== undefined && { testID: props.testID })}
    >
      {props.children}
    </NshTitleBar>
  );
}

export type TabsVariant = "pill" | "capsule" | "segmented" | "underline";

export interface TabsProps {
  variant?: TabsVariant;
  orientation?: Axis;
  accessibilityLabel?: string;
  class?: string;
  testID?: string;
  children?: JSX.Element;
}

const TABS_CONTAINER_CLASSES: Readonly<Record<TabsVariant, string>> = {
  pill: "flex-row items-center gap-1 select-none",
  capsule: "flex-row items-center gap-0.5 select-none",
  segmented:
    "flex-row items-center p-0.5 bg-surface-card-dim rounded-(--radius-row) corner-squircle select-none",
  underline: "flex-row items-center gap-2 border-b border-line-hair select-none",
};

const TABS_INDICATOR_CLASSES: Readonly<Record<TabsVariant, string>> = {
  pill: "inset-y-0 bg-surface-popover rounded-(--radius-row) corner-squircle",
  capsule:
    "inset-y-0 bg-surface-popover rounded-(--radius-capsule) border-[0.5px] border-line-hair",
  segmented: "inset-y-0.5 bg-surface-card rounded-(--radius-inner) corner-squircle",
  underline: "bottom-0 h-[2px] bg-accent rounded-(--radius-capsule)",
};

/**
 * Semantic tab list wrapping `nsh/base` `Tabs` with native spring indicator motion.
 */
export function Tabs(props: TabsProps) {
  const variant = () => props.variant ?? "pill";
  const classes = () => {
    const base = TABS_CONTAINER_CLASSES[variant()];
    return props.class ? `${base} ${props.class}` : base;
  };

  return (
    <NshTabs
      orientation={props.orientation ?? "horizontal"}
      class={classes()}
      indicatorClass={TABS_INDICATOR_CLASSES[variant()]}
      {...(props.accessibilityLabel !== undefined && {
        accessibilityLabel: props.accessibilityLabel,
      })}
      {...(props.testID !== undefined && { testID: props.testID })}
    >
      {props.children}
    </NshTabs>
  );
}

export type TabSize = "sm" | "md";

export interface TabProps {
  selected?: boolean;
  disabled?: boolean;
  size?: TabSize;
  accessibilityLabel?: string;
  accessibilityDescription?: string;
  class?: string;
  testID?: string;
  onPress?: () => void;
  onContextMenu?: (event: { pagePosition: { x: number; y: number } }) => void;
  children?: JSX.Element;
}

const TAB_SIZE_CLASSES: Readonly<Record<TabSize, string>> = {
  sm: "h-[26px] px-2 text-(--text-body-sm) rounded-(--radius-inner)",
  md: "h-[32px] px-2.5 text-(--text-body-sm) rounded-(--radius-row)",
};

/**
 * Semantic tab item wrapping `nsh/base` `Tab`.
 * Uses system arrow cursor, squircle corners, and non-selectable navigation text.
 */
export function Tab(props: TabProps) {
  const classes = () => {
    const size = TAB_SIZE_CLASSES[props.size ?? "md"];
    const base =
      "group flex-row items-center gap-1.5 corner-squircle cursor-default select-none text-fg-muted hover:text-fg selected:text-fg disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-line-focus";
    return props.class ? `${base} ${size} ${props.class}` : `${base} ${size}`;
  };

  return (
    <NshTab
      class={classes()}
      {...(props.selected !== undefined && { selected: props.selected })}
      {...(props.disabled !== undefined && { disabled: props.disabled })}
      {...(props.accessibilityLabel !== undefined && {
        accessibilityLabel: props.accessibilityLabel,
      })}
      {...(props.accessibilityDescription !== undefined && {
        accessibilityDescription: props.accessibilityDescription,
      })}
      {...(props.testID !== undefined && { testID: props.testID })}
      {...(props.onPress !== undefined && { onPress: props.onPress })}
      {...(props.onContextMenu !== undefined && { onContextMenu: props.onContextMenu })}
    >
      {props.children}
    </NshTab>
  );
}
