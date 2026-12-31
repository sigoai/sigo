"use client";

import { CheckIcon, ChevronRightIcon } from "lucide-react";
import { DropdownMenu as DropdownMenuPrimitive, Slot } from "radix-ui";
import * as React from "react";

import {
  OVERLAY_ANIMATION_CLASS,
  OVERLAY_CHECK_ICON_CLASS,
  OVERLAY_CHECK_ITEM_CLASS,
  OVERLAY_CHECK_SLOT_CLASS,
  OVERLAY_FOOTER_CLASS,
  OVERLAY_INDICATOR_ITEM_CLASS,
  OVERLAY_INDICATOR_SLOT_CLASS,
  OVERLAY_ITEM_CLASS,
  OVERLAY_LABEL_CLASS,
  OVERLAY_SEPARATOR_CLASS,
  OVERLAY_SHORTCUT_CLASS,
  OVERLAY_SUB_CHEVRON_CLASS,
  OVERLAY_SUB_TRIGGER_CLASS,
  overlayContentVariants,
} from "./lib/overlay-shell.ts";
import { reportPointerExit } from "./lib/submenu-pointer.ts";
import { cn } from "./lib/utils.ts";
import { usePortalContainer } from "./portal-container.tsx";

function DropdownMenu({ ...props }: React.ComponentProps<typeof DropdownMenuPrimitive.Root>) {
  return <DropdownMenuPrimitive.Root data-slot="dropdown-menu" {...props} />;
}

function DropdownMenuPortal({
  container,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Portal>) {
  const defaultContainer = usePortalContainer();
  return (
    <DropdownMenuPrimitive.Portal
      data-slot="dropdown-menu-portal"
      container={container ?? defaultContainer}
      {...props}
    />
  );
}

function DropdownMenuTrigger({
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Trigger>) {
  return <DropdownMenuPrimitive.Trigger data-slot="dropdown-menu-trigger" {...props} />;
}

function DropdownMenuContent({
  className,
  sideOffset = 4,
  portalContainer,
  onPointerDownOutside,
  ...props
}: React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.Content> & {
  portalContainer?: HTMLElement | null;
}) {
  const defaultContainer = usePortalContainer();
  const contentRef = React.useRef<HTMLDivElement>(null);
  return (
    <DropdownMenuPrimitive.Portal container={portalContainer ?? defaultContainer}>
      <DropdownMenuPrimitive.Content
        ref={contentRef}
        data-slot="dropdown-menu-content"
        sideOffset={sideOffset}
        className={cn(
          overlayContentVariants(),
          OVERLAY_ANIMATION_CLASS,
          "max-h-(--radix-dropdown-menu-content-available-height) min-w-50 origin-(--radix-dropdown-menu-content-transform-origin) overflow-x-hidden overflow-y-auto",
          className,
        )}
        onPointerDownOutside={(event) => {
          onPointerDownOutside?.(event);
          // The trigger toggles its own menu, so a press on it is not an outside press. A menu that
          // is still animating out would otherwise dismiss the reopening the same press asked for.
          const triggerId = contentRef.current?.getAttribute("aria-labelledby");
          const target = event.detail.originalEvent.target;
          if (
            triggerId &&
            target instanceof Element &&
            target.closest(`#${CSS.escape(triggerId)}`)
          ) {
            event.preventDefault();
          }
        }}
        {...props}
      />
    </DropdownMenuPrimitive.Portal>
  );
}

function DropdownMenuGroup({ ...props }: React.ComponentProps<typeof DropdownMenuPrimitive.Group>) {
  return <DropdownMenuPrimitive.Group data-slot="dropdown-menu-group" {...props} />;
}

function DropdownMenuItem({
  className,
  inset,
  variant = "default",
  selected,
  children,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Item> & {
  inset?: boolean;
  variant?: "default" | "destructive";
  /** When set (true / false), renders as a selectable row with a trailing check slot; when omitted, renders as a plain action row. */
  selected?: boolean;
}) {
  const selectable = selected !== undefined;
  return (
    <DropdownMenuPrimitive.Item
      data-slot="dropdown-menu-item"
      data-inset={inset}
      data-variant={variant}
      data-selected={selected || undefined}
      className={cn(OVERLAY_ITEM_CLASS, selectable && OVERLAY_CHECK_ITEM_CLASS, className)}
      {...props}
    >
      {selectable
        ? // With asChild, inject the checkmark inside the child (e.g. Link) via Slottable; Slot only inspects direct array children.
          [
            <Slot.Slottable key="content">{children}</Slot.Slottable>,
            selected && (
              <span
                key="indicator"
                data-slot="dropdown-menu-item-indicator"
                className={OVERLAY_CHECK_SLOT_CLASS}
              >
                <CheckIcon className={OVERLAY_CHECK_ICON_CLASS} />
              </span>
            ),
          ]
        : children}
    </DropdownMenuPrimitive.Item>
  );
}

function DropdownMenuCheckboxItem({
  className,
  children,
  checked,
  indicator,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.CheckboxItem> & {
  /** Custom indicator renderer; defaults to CheckIcon (rendered only when checked). */
  indicator?: (state: { checked: boolean | "indeterminate" | undefined }) => React.ReactNode;
}) {
  return (
    <DropdownMenuPrimitive.CheckboxItem
      data-slot="dropdown-menu-checkbox-item"
      className={cn(OVERLAY_INDICATOR_ITEM_CLASS, className)}
      {...(checked !== undefined && { checked })}
      {...props}
    >
      {indicator ? (
        <span className="pointer-events-none absolute left-2 flex items-center justify-center">
          {indicator({ checked })}
        </span>
      ) : (
        <span className={OVERLAY_INDICATOR_SLOT_CLASS}>
          <DropdownMenuPrimitive.ItemIndicator>
            <CheckIcon className={OVERLAY_CHECK_ICON_CLASS} />
          </DropdownMenuPrimitive.ItemIndicator>
        </span>
      )}
      {children}
    </DropdownMenuPrimitive.CheckboxItem>
  );
}

function DropdownMenuRadioGroup({
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.RadioGroup>) {
  return <DropdownMenuPrimitive.RadioGroup data-slot="dropdown-menu-radio-group" {...props} />;
}

function DropdownMenuRadioItem({
  className,
  children,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.RadioItem>) {
  return (
    <DropdownMenuPrimitive.RadioItem
      data-slot="dropdown-menu-radio-item"
      className={cn(OVERLAY_ITEM_CLASS, OVERLAY_CHECK_ITEM_CLASS, className)}
      {...props}
    >
      {children}
      <span data-slot="dropdown-menu-radio-item-indicator" className={OVERLAY_CHECK_SLOT_CLASS}>
        <DropdownMenuPrimitive.ItemIndicator>
          <CheckIcon className={OVERLAY_CHECK_ICON_CLASS} />
        </DropdownMenuPrimitive.ItemIndicator>
      </span>
    </DropdownMenuPrimitive.RadioItem>
  );
}

function DropdownMenuLabel({
  className,
  inset,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Label> & {
  inset?: boolean;
}) {
  return (
    <DropdownMenuPrimitive.Label
      data-slot="dropdown-menu-label"
      data-inset={inset}
      className={cn(OVERLAY_LABEL_CLASS, className)}
      {...props}
    />
  );
}

function DropdownMenuSeparator({
  className,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Separator>) {
  return (
    <DropdownMenuPrimitive.Separator
      data-slot="dropdown-menu-separator"
      className={cn(OVERLAY_SEPARATOR_CLASS, className)}
      {...props}
    />
  );
}

function DropdownMenuFooter({ className, ...props }: React.ComponentProps<"p">) {
  return (
    <p
      data-slot="dropdown-menu-footer"
      className={cn(OVERLAY_FOOTER_CLASS, className)}
      {...props}
    />
  );
}

function DropdownMenuShortcut({ className, ...props }: React.ComponentProps<"span">) {
  return (
    <span
      data-slot="dropdown-menu-shortcut"
      className={cn(OVERLAY_SHORTCUT_CLASS, className)}
      {...props}
    />
  );
}

function DropdownMenuSub({ ...props }: React.ComponentProps<typeof DropdownMenuPrimitive.Sub>) {
  return <DropdownMenuPrimitive.Sub data-slot="dropdown-menu-sub" {...props} />;
}

function DropdownMenuSubTrigger({
  className,
  inset,
  children,
  onPointerLeave,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.SubTrigger> & {
  inset?: boolean;
}) {
  return (
    <DropdownMenuPrimitive.SubTrigger
      data-slot="dropdown-menu-sub-trigger"
      data-inset={inset}
      className={cn(OVERLAY_SUB_TRIGGER_CLASS, className)}
      {...props}
      onPointerLeave={(event) => {
        reportPointerExit(event);
        onPointerLeave?.(event);
      }}
    >
      {children}
      <ChevronRightIcon className={OVERLAY_SUB_CHEVRON_CLASS} />
    </DropdownMenuPrimitive.SubTrigger>
  );
}

function DropdownMenuSubContent({
  className,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.SubContent>) {
  return (
    <DropdownMenuPrimitive.SubContent
      data-slot="dropdown-menu-sub-content"
      className={cn(
        overlayContentVariants(),
        OVERLAY_ANIMATION_CLASS,
        "min-w-50 origin-(--radix-dropdown-menu-content-transform-origin) overflow-hidden",
        className,
      )}
      {...props}
    />
  );
}

export {
  DropdownMenu,
  DropdownMenuPortal,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuItem,
  DropdownMenuCheckboxItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuFooter,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuSubContent,
};
