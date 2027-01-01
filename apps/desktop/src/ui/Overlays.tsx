import {
  cleanup,
  computed,
  Overlay as NshOverlay,
  type JSX,
  signal,
  Text,
  type ViewRef,
  split,
} from "nsh";
import {
  Command as NshCommand,
  Dialog as NshDialog,
  HoverCard as NshHoverCard,
  Popover as NshPopover,
  Sheet as NshSheet,
  Tooltip as NshTooltip,
  type Align,
  type CommandEntry,
  type CommandGroup,
  type CommandItem,
  type CommandRef,
  type DialogChangeReason,
  type OpenChangeReason,
  type Placement,
  type SheetDetent,
} from "nsh/base";

import { glassClass, glassStyle } from "./Glass.ts";

export type PopoverSize = "sm" | "md" | "lg";

export interface PopoverProps {
  open?: boolean;
  defaultOpen?: boolean;
  placement?: Placement;
  align?: Align;
  offset?: number;
  size?: PopoverSize;
  closeOnEscape?: boolean;
  closeOnPressOutside?: boolean;
  anchor?: ViewRef | null;
  trigger?: JSX.Element;
  children?: JSX.Element;
  class?: string;
  testID?: string;
  onOpenChange?: (event: { open: boolean; reason: OpenChangeReason }) => void;
  onOpen?: () => void;
  onClose?: () => void;
  onCancel?: () => void;
}

const POPOVER_SIZES: Readonly<Record<PopoverSize, string>> = {
  sm: "min-w-[180px] p-1.5",
  md: "min-w-[240px] p-2",
  lg: "min-w-[320px] p-3",
};

/**
 * Anchored popover wrapping `nsh/base` `Popover` (native borderless NSPanel on macOS).
 */
export function Popover(props: PopoverProps) {
  const [passed] = split(props, [
    "open",
    "defaultOpen",
    "placement",
    "align",
    "offset",
    "closeOnEscape",
    "closeOnPressOutside",
    "anchor",
    "trigger",
    "testID",
    "onOpenChange",
    "onOpen",
    "onClose",
    "onCancel",
  ]);
  const popupClasses = () => {
    const size = POPOVER_SIZES[props.size ?? "md"];
    const base = `${glassClass("bg-surface-popover border border-line")} rounded-(--radius-card) corner-squircle antialiased ${size}`;
    return props.class ? `${base} ${props.class}` : base;
  };

  return (
    <NshPopover popupClass={popupClasses()} popupStyle={glassStyle()} {...passed}>
      {props.children}
    </NshPopover>
  );
}

/** `question` 400px, `form` 480px (rule D1). `reading` only shows something: it has a close button. */
export type DialogSize = "question" | "form" | "reading" | "palette";

export interface DialogProps {
  open?: boolean;
  size?: DialogSize;
  scrim?: boolean;
  /** Over the main window, which goes out of focus behind it (rule D1). Not for Settings. */
  overMain?: boolean;
  role?: "dialog" | "alertdialog";
  animation?: "slide" | "fade" | "none";
  closeOnEscape?: boolean;
  closeOnBackdropPress?: boolean;
  accessibilityLabel?: string;
  accessibilityDescription?: string;
  class?: string;
  testID?: string;
  backdropTestID?: string;
  children?: JSX.Element;
  onOpenChange?: (event: { open: boolean; reason: DialogChangeReason }) => void;
  onOpen?: () => void;
  onClose?: () => void;
  onCancel?: () => void;
}

const DIALOG_SIZES: Readonly<Record<DialogSize, string>> = {
  question: "w-[400px] p-6",
  form: "w-[480px] p-6",
  reading: "w-[640px] p-6",
  palette: "w-[680px] overflow-hidden",
};

const overMain = signal<readonly (() => boolean)[]>([]);

/** A dialog is over the main window. `OutOfFocus` draws what that means. */
export function dialogOverMain(): boolean {
  return overMain().some((isOpen) => isOpen());
}

/**
 * Centered modal dialog wrapping `nsh/base` `Dialog`: one surface, with `DialogBody` inside.
 */
export function Dialog(props: DialogProps) {
  const [passed] = split(props, [
    "open",
    "role",
    "animation",
    "closeOnEscape",
    "closeOnBackdropPress",
    "accessibilityLabel",
    "accessibilityDescription",
    "testID",
    "backdropTestID",
    "onOpenChange",
    "onOpen",
    "onClose",
    "onCancel",
  ]);
  // Closed dialogs are mounted with the shell. Building their content only once one opens keeps
  // its text fields and layout out of the startup path; it then stays for the close animation.
  const opened = computed<boolean>((previous) => previous === true || props.open !== false);
  if (props.overMain) {
    const isOpen = () => props.open !== false;
    overMain.update((dialogs) => [...dialogs, isOpen]);
    cleanup(() => overMain.update((dialogs) => dialogs.filter((dialog) => dialog !== isOpen)));
  }
  const popupClasses = () => {
    const size = DIALOG_SIZES[props.size ?? "question"];
    const surface = props.size === "palette" ? "bg-surface-modal" : "bg-surface-popover shadow-xl";
    const base = `m-auto max-w-[92%] ${surface} border-[0.5px] border-line rounded-(--radius-panel) corner-squircle antialiased ${size}`;
    return props.class ? `${base} ${props.class}` : base;
  };

  return (
    <NshDialog
      class={popupClasses()}
      backdropClass={props.scrim === false || props.overMain ? "bg-transparent" : "bg-fill-scrim"}
      {...passed}
    >
      {() => (opened() ? props.children : null)}
    </NshDialog>
  );
}

export interface SheetProps {
  open?: boolean;
  defaultOpen?: boolean;
  side?: Placement;
  scrim?: boolean;
  closeOnEscape?: boolean;
  closeOnBackdropPress?: boolean;
  autoFocus?: boolean;
  detents?: SheetDetent[];
  accessibilityLabel?: string;
  footer?: JSX.Element;
  class?: string;
  testID?: string;
  children?: JSX.Element;
  onOpenChange?: (event: { open: boolean; reason: OpenChangeReason }) => void;
  onOpen?: () => void;
  onClose?: () => void;
  onCancel?: () => void;
}

/**
 * Edge-anchored sheet wrapping `nsh/base` `Sheet`.
 */
export function Sheet(props: SheetProps) {
  const [passed] = split(props, [
    "open",
    "defaultOpen",
    "side",
    "closeOnEscape",
    "closeOnBackdropPress",
    "autoFocus",
    "detents",
    "accessibilityLabel",
    "footer",
    "testID",
    "onOpenChange",
    "onOpen",
    "onClose",
    "onCancel",
  ]);
  const popupClasses = () => {
    const base = "bg-surface-modal border border-line corner-squircle antialiased";
    return props.class ? `${base} ${props.class}` : base;
  };

  return (
    <NshSheet
      popupClass={popupClasses()}
      backdropClass={props.scrim === false ? "bg-transparent" : "bg-fill-scrim"}
      {...passed}
    >
      {props.children}
    </NshSheet>
  );
}

export interface TooltipProps {
  open?: boolean;
  placement?: Placement;
  align?: Align;
  offset?: number;
  delay?: number;
  disabled?: boolean;
  class?: string;
  testID?: string;
  children?: JSX.Element;
  onOpenChange?: (event: { open: boolean; reason: OpenChangeReason }) => void;
}

/**
 * Semantic tooltip bubble wrapping `nsh/base` `Tooltip`.
 * Uses NSH's built-in 500ms hover delay and 300ms warm-handoff grace period.
 */
export function Tooltip(props: TooltipProps) {
  const [passed] = split(props, [
    "open",
    "placement",
    "align",
    "offset",
    "delay",
    "disabled",
    "testID",
    "onOpenChange",
  ]);
  const classes = () => {
    const base =
      "px-[7px] py-[3px] bg-surface-tooltip rounded-(--radius-inner) corner-squircle antialiased";
    return props.class ? `${base} ${props.class}` : base;
  };

  return (
    <NshTooltip class={classes()} {...passed}>
      {/* A string handed on as `children` draws nothing outside a `Text`: the bubble was an empty dot. */}
      <Text class="text-(--text-caption) leading-[16px] text-fg-on-tooltip select-none">
        {props.children}
      </Text>
    </NshTooltip>
  );
}

export interface HoverCardProps {
  open?: boolean;
  placement?: Placement;
  align?: Align;
  offset?: number;
  openDelay?: number;
  closeDelay?: number;
  trigger?: JSX.Element;
  children?: JSX.Element;
  class?: string;
  testID?: string;
  onOpenChange?: (event: { open: boolean; reason: OpenChangeReason }) => void;
}

/**
 * Card about its trigger wrapping `nsh/base` `HoverCard`. The pointer opens it; the keyboard does
 * not, so a trigger that is a stop of the focus sets `open` itself.
 */
export function HoverCard(props: HoverCardProps) {
  const [passed] = split(props, [
    "open",
    "placement",
    "align",
    "offset",
    "openDelay",
    "closeDelay",
    "trigger",
    "testID",
    "onOpenChange",
  ]);
  const popupClasses = () => {
    const base = `${glassClass("bg-surface-popover border border-line")} rounded-(--radius-card) corner-squircle px-3 pt-2.5 pb-3 antialiased`;
    return props.class ? `${base} ${props.class}` : base;
  };

  return (
    <NshHoverCard popupClass={popupClasses()} popupStyle={glassStyle()} {...passed}>
      {props.children}
    </NshHoverCard>
  );
}

export interface CommandProps {
  ref?: CommandRef | ((ref: CommandRef) => void);
  items?: CommandItem[];
  query?: string | null;
  defaultQuery?: string | null;
  searchable?: boolean;
  filterable?: boolean;
  placeholder?: string | null;
  autoFocus?: boolean;
  loading?: boolean;
  separator?: boolean;
  accessibilityLabel?: string | null;
  searchAccessibilityLabel?: string | null;
  header?: JSX.Element;
  footer?: JSX.Element;
  empty?: JSX.Element;
  searchPrefix?: JSX.Element;
  searchSuffix?: JSX.Element;
  renderItem?: (value: CommandEntry) => JSX.Element;
  renderGroup?: (value: CommandGroup) => JSX.Element;
  class?: string;
  testID?: string;
  onSelect?: (event: { id: string }) => void;
  onHighlightChange?: (event: { highlighted: string | null }) => void;
  onQueryChange?: (event: { query: string }) => void;
  onCancel?: () => void;
}

/**
 * Semantic command palette list wrapping `nsh/base` `Command`.
 */
export function Command(props: CommandProps) {
  const [passed] = split(props, [
    "ref",
    "items",
    "query",
    "defaultQuery",
    "searchable",
    "filterable",
    "placeholder",
    "autoFocus",
    "loading",
    "separator",
    "accessibilityLabel",
    "searchAccessibilityLabel",
    "header",
    "footer",
    "empty",
    "searchPrefix",
    "searchSuffix",
    "renderItem",
    "renderGroup",
    "testID",
    "onSelect",
    "onHighlightChange",
    "onQueryChange",
    "onCancel",
  ]);
  const classes = () => {
    const base = "flex-col bg-surface-popover text-fg corner-squircle select-none";
    return props.class ? `${base} ${props.class}` : base;
  };

  return (
    <NshCommand
      class={classes()}
      searchBarClass="flex-row items-center gap-2 px-3 py-2.5 border-b border-line-hair"
      searchClass="flex-1 text-(--text-body) text-fg placeholder:text-fg-subtle"
      listClass="max-h-[420px] p-1.5"
      itemClass="px-2.5 py-2 rounded-(--radius-row) corner-squircle text-(--text-body) text-fg cursor-default hover:bg-fill-hover focus:bg-fill-selected disabled:opacity-45"
      groupClass="px-2.5 pt-2 pb-1 text-(--text-caption) text-fg-subtle"
      separatorClass="h-[1px] my-1 bg-line-hair"
      {...passed}
    />
  );
}

export interface OverlayProps {
  class?: string;
  anchor?: ViewRef;
  placement?: Placement;
  align?: Align;
  offset?: number;
  testID?: string;
  children?: JSX.Element;
}

/**
 * Root-level overlay wrapper over `nsh` `Overlay` for floating HUDs and toasts.
 */
export function Overlay(props: OverlayProps) {
  const [passed] = split(props, ["anchor", "placement", "align", "offset", "testID"]);
  const classes = () => (props.class ? `antialiased ${props.class}` : "antialiased");
  return (
    <NshOverlay class={classes()} {...passed}>
      {props.children}
    </NshOverlay>
  );
}
