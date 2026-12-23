import { computed, Overlay as NshOverlay, type JSX, type ViewRef } from "nsh";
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
  const popupClasses = () => {
    const size = POPOVER_SIZES[props.size ?? "md"];
    const base = `bg-surface-popover border border-line rounded-(--radius-card) corner-squircle ${size}`;
    return props.class ? `${base} ${props.class}` : base;
  };

  return (
    <NshPopover
      popupClass={popupClasses()}
      {...(props.open !== undefined && { open: props.open })}
      {...(props.defaultOpen !== undefined && { defaultOpen: props.defaultOpen })}
      {...(props.placement !== undefined && { placement: props.placement })}
      {...(props.align !== undefined && { align: props.align })}
      {...(props.offset !== undefined && { offset: props.offset })}
      {...(props.closeOnEscape !== undefined && { closeOnEscape: props.closeOnEscape })}
      {...(props.closeOnPressOutside !== undefined && {
        closeOnPressOutside: props.closeOnPressOutside,
      })}
      {...(props.anchor !== undefined && { anchor: props.anchor })}
      {...(props.trigger !== undefined && { trigger: props.trigger })}
      {...(props.testID !== undefined && { testID: props.testID })}
      {...(props.onOpenChange !== undefined && { onOpenChange: props.onOpenChange })}
      {...(props.onOpen !== undefined && { onOpen: props.onOpen })}
      {...(props.onClose !== undefined && { onClose: props.onClose })}
      {...(props.onCancel !== undefined && { onCancel: props.onCancel })}
    >
      {props.children}
    </NshPopover>
  );
}

/** `reading` only shows something: it has a close button and no Cancel (rules D1 and D4). */
export type DialogSize = "sm" | "md" | "confirm" | "wide" | "palette" | "reading";

export interface DialogProps {
  open?: boolean;
  size?: DialogSize;
  scrim?: boolean;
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
  sm: "w-[420px] max-w-[92%] p-4 rounded-(--radius-panel)",
  confirm: "w-[380px] max-w-[92%] p-5 rounded-(--radius-panel)",
  wide: "w-[460px] max-w-[92%] p-5 rounded-(--radius-panel)",
  md: "w-[560px] max-w-[92%] p-5 rounded-(--radius-panel)",
  reading: "w-[640px] max-w-[92%] p-6 rounded-(--radius-panel)",
  palette: "w-[680px] max-w-[92%] rounded-(--radius-panel) overflow-hidden",
};

/**
 * Centered modal dialog wrapping `nsh/base` `Dialog`.
 */
export function Dialog(props: DialogProps) {
  // Closed dialogs are mounted with the shell. Building their content only once one opens keeps
  // its text fields and layout out of the startup path; it then stays for the close animation.
  const opened = computed<boolean>((previous) => previous === true || props.open !== false);
  const popupClasses = () => {
    const size = DIALOG_SIZES[props.size ?? "md"];
    const surface =
      props.size === "confirm" || props.size === "wide" || props.size === "reading"
        ? "bg-surface-popover shadow-xl"
        : "bg-surface-modal";
    const base = `m-auto ${surface} border border-line corner-squircle ${size}`;
    return props.class ? `${base} ${props.class}` : base;
  };

  return (
    <NshDialog
      class={popupClasses()}
      backdropClass={props.scrim === false ? "bg-transparent" : "bg-fill-scrim"}
      {...(props.open !== undefined && { open: props.open })}
      {...(props.role !== undefined && { role: props.role })}
      {...(props.animation !== undefined && { animation: props.animation })}
      {...(props.closeOnEscape !== undefined && { closeOnEscape: props.closeOnEscape })}
      {...(props.closeOnBackdropPress !== undefined && {
        closeOnBackdropPress: props.closeOnBackdropPress,
      })}
      {...(props.accessibilityLabel !== undefined && {
        accessibilityLabel: props.accessibilityLabel,
      })}
      {...(props.accessibilityDescription !== undefined && {
        accessibilityDescription: props.accessibilityDescription,
      })}
      {...(props.testID !== undefined && { testID: props.testID })}
      {...(props.backdropTestID !== undefined && { backdropTestID: props.backdropTestID })}
      {...(props.onOpenChange !== undefined && { onOpenChange: props.onOpenChange })}
      {...(props.onOpen !== undefined && { onOpen: props.onOpen })}
      {...(props.onClose !== undefined && { onClose: props.onClose })}
      {...(props.onCancel !== undefined && { onCancel: props.onCancel })}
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
  const popupClasses = () => {
    const base = "bg-surface-modal border border-line corner-squircle";
    return props.class ? `${base} ${props.class}` : base;
  };

  return (
    <NshSheet
      popupClass={popupClasses()}
      backdropClass={props.scrim === false ? "bg-transparent" : "bg-fill-scrim"}
      {...(props.open !== undefined && { open: props.open })}
      {...(props.defaultOpen !== undefined && { defaultOpen: props.defaultOpen })}
      {...(props.side !== undefined && { side: props.side })}
      {...(props.closeOnEscape !== undefined && { closeOnEscape: props.closeOnEscape })}
      {...(props.closeOnBackdropPress !== undefined && {
        closeOnBackdropPress: props.closeOnBackdropPress,
      })}
      {...(props.autoFocus !== undefined && { autoFocus: props.autoFocus })}
      {...(props.detents !== undefined && { detents: props.detents })}
      {...(props.accessibilityLabel !== undefined && {
        accessibilityLabel: props.accessibilityLabel,
      })}
      {...(props.footer !== undefined && { footer: props.footer })}
      {...(props.testID !== undefined && { testID: props.testID })}
      {...(props.onOpenChange !== undefined && { onOpenChange: props.onOpenChange })}
      {...(props.onOpen !== undefined && { onOpen: props.onOpen })}
      {...(props.onClose !== undefined && { onClose: props.onClose })}
      {...(props.onCancel !== undefined && { onCancel: props.onCancel })}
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
}

/**
 * Semantic tooltip bubble wrapping `nsh/base` `Tooltip`.
 * Uses NSH's built-in 500ms hover delay and 300ms warm-handoff grace period.
 */
export function Tooltip(props: TooltipProps) {
  const classes = () => {
    const base =
      "px-2 py-1 bg-surface-popover border border-line rounded-(--radius-inner) corner-squircle text-(--text-label) text-fg-on-popover select-none";
    return props.class ? `${base} ${props.class}` : base;
  };

  return (
    <NshTooltip
      class={classes()}
      {...(props.open !== undefined && { open: props.open })}
      {...(props.placement !== undefined && { placement: props.placement })}
      {...(props.align !== undefined && { align: props.align })}
      {...(props.offset !== undefined && { offset: props.offset })}
      {...(props.delay !== undefined && { delay: props.delay })}
      {...(props.disabled !== undefined && { disabled: props.disabled })}
      {...(props.testID !== undefined && { testID: props.testID })}
    >
      {props.children}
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
  const popupClasses = () => {
    const base =
      "bg-surface-popover border border-line rounded-(--radius-card) corner-squircle px-3 pt-2.5 pb-3";
    return props.class ? `${base} ${props.class}` : base;
  };

  return (
    <NshHoverCard
      popupClass={popupClasses()}
      {...(props.open !== undefined && { open: props.open })}
      {...(props.placement !== undefined && { placement: props.placement })}
      {...(props.align !== undefined && { align: props.align })}
      {...(props.offset !== undefined && { offset: props.offset })}
      {...(props.openDelay !== undefined && { openDelay: props.openDelay })}
      {...(props.closeDelay !== undefined && { closeDelay: props.closeDelay })}
      {...(props.trigger !== undefined && { trigger: props.trigger })}
      {...(props.testID !== undefined && { testID: props.testID })}
      {...(props.onOpenChange !== undefined && { onOpenChange: props.onOpenChange })}
    >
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
      {...(props.ref !== undefined && { ref: props.ref })}
      {...(props.items !== undefined && { items: props.items })}
      {...(props.query !== undefined && { query: props.query })}
      {...(props.defaultQuery !== undefined && { defaultQuery: props.defaultQuery })}
      {...(props.searchable !== undefined && { searchable: props.searchable })}
      {...(props.filterable !== undefined && { filterable: props.filterable })}
      {...(props.placeholder !== undefined && { placeholder: props.placeholder })}
      {...(props.autoFocus !== undefined && { autoFocus: props.autoFocus })}
      {...(props.loading !== undefined && { loading: props.loading })}
      {...(props.separator !== undefined && { separator: props.separator })}
      {...(props.accessibilityLabel !== undefined && {
        accessibilityLabel: props.accessibilityLabel,
      })}
      {...(props.searchAccessibilityLabel !== undefined && {
        searchAccessibilityLabel: props.searchAccessibilityLabel,
      })}
      {...(props.header !== undefined && { header: props.header })}
      {...(props.footer !== undefined && { footer: props.footer })}
      {...(props.empty !== undefined && { empty: props.empty })}
      {...(props.searchPrefix !== undefined && { searchPrefix: props.searchPrefix })}
      {...(props.searchSuffix !== undefined && { searchSuffix: props.searchSuffix })}
      {...(props.renderItem !== undefined && { renderItem: props.renderItem })}
      {...(props.renderGroup !== undefined && { renderGroup: props.renderGroup })}
      {...(props.testID !== undefined && { testID: props.testID })}
      {...(props.onSelect !== undefined && { onSelect: props.onSelect })}
      {...(props.onHighlightChange !== undefined && {
        onHighlightChange: props.onHighlightChange,
      })}
      {...(props.onQueryChange !== undefined && { onQueryChange: props.onQueryChange })}
      {...(props.onCancel !== undefined && { onCancel: props.onCancel })}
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
  return (
    <NshOverlay
      {...(props.class !== undefined && { class: props.class })}
      {...(props.anchor !== undefined && { anchor: props.anchor })}
      {...(props.placement !== undefined && { placement: props.placement })}
      {...(props.align !== undefined && { align: props.align })}
      {...(props.offset !== undefined && { offset: props.offset })}
      {...(props.testID !== undefined && { testID: props.testID })}
    >
      {props.children}
    </NshOverlay>
  );
}
