"use client";

import { CheckIcon, ChevronRightIcon, CircleIcon } from "lucide-react";
import { ContextMenu as ContextMenuPrimitive } from "radix-ui";
import * as React from "react";

import {
  OVERLAY_ANIMATION_CLASS,
  OVERLAY_CHECK_ICON_CLASS,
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

function ContextMenu({ ...props }: React.ComponentProps<typeof ContextMenuPrimitive.Root>) {
  return <ContextMenuPrimitive.Root data-slot="context-menu" {...props} />;
}

function ContextMenuTrigger({
  ...props
}: React.ComponentProps<typeof ContextMenuPrimitive.Trigger>) {
  return <ContextMenuPrimitive.Trigger data-slot="context-menu-trigger" {...props} />;
}

function ContextMenuGroup({ ...props }: React.ComponentProps<typeof ContextMenuPrimitive.Group>) {
  return <ContextMenuPrimitive.Group data-slot="context-menu-group" {...props} />;
}

function ContextMenuPortal({
  container,
  ...props
}: React.ComponentProps<typeof ContextMenuPrimitive.Portal>) {
  const defaultContainer = usePortalContainer();
  return (
    <ContextMenuPrimitive.Portal
      data-slot="context-menu-portal"
      container={container ?? defaultContainer}
      {...props}
    />
  );
}

function ContextMenuSub({ ...props }: React.ComponentProps<typeof ContextMenuPrimitive.Sub>) {
  return <ContextMenuPrimitive.Sub data-slot="context-menu-sub" {...props} />;
}

function ContextMenuRadioGroup({
  ...props
}: React.ComponentProps<typeof ContextMenuPrimitive.RadioGroup>) {
  return <ContextMenuPrimitive.RadioGroup data-slot="context-menu-radio-group" {...props} />;
}

function ContextMenuSubTrigger({
  className,
  inset,
  children,
  onPointerLeave,
  ...props
}: React.ComponentProps<typeof ContextMenuPrimitive.SubTrigger> & {
  inset?: boolean;
}) {
  return (
    <ContextMenuPrimitive.SubTrigger
      data-slot="context-menu-sub-trigger"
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
    </ContextMenuPrimitive.SubTrigger>
  );
}

function ContextMenuSubContent({
  className,
  ...props
}: React.ComponentProps<typeof ContextMenuPrimitive.SubContent>) {
  return (
    <ContextMenuPrimitive.SubContent
      data-slot="context-menu-sub-content"
      className={cn(
        overlayContentVariants(),
        OVERLAY_ANIMATION_CLASS,
        "min-w-50 origin-(--radix-context-menu-content-transform-origin) overflow-hidden",
        className,
      )}
      {...props}
    />
  );
}

function ContextMenuContent({
  className,
  ...props
}: React.ComponentProps<typeof ContextMenuPrimitive.Content>) {
  const defaultContainer = usePortalContainer();
  return (
    <ContextMenuPrimitive.Portal container={defaultContainer}>
      <ContextMenuPrimitive.Content
        data-slot="context-menu-content"
        className={cn(
          overlayContentVariants(),
          OVERLAY_ANIMATION_CLASS,
          "max-h-(--radix-context-menu-content-available-height) min-w-50 origin-(--radix-context-menu-content-transform-origin) overflow-x-hidden overflow-y-auto",
          className,
        )}
        {...props}
      />
    </ContextMenuPrimitive.Portal>
  );
}

function ContextMenuItem({
  className,
  inset,
  variant = "default",
  ...props
}: React.ComponentProps<typeof ContextMenuPrimitive.Item> & {
  inset?: boolean;
  variant?: "default" | "destructive";
}) {
  return (
    <ContextMenuPrimitive.Item
      data-slot="context-menu-item"
      data-inset={inset}
      data-variant={variant}
      className={cn(OVERLAY_ITEM_CLASS, className)}
      {...props}
    />
  );
}

function ContextMenuCheckboxItem({
  className,
  children,
  checked,
  ...props
}: React.ComponentProps<typeof ContextMenuPrimitive.CheckboxItem>) {
  return (
    <ContextMenuPrimitive.CheckboxItem
      data-slot="context-menu-checkbox-item"
      className={cn(OVERLAY_INDICATOR_ITEM_CLASS, className)}
      {...(checked !== undefined && { checked })}
      {...props}
    >
      <span className={OVERLAY_INDICATOR_SLOT_CLASS}>
        <ContextMenuPrimitive.ItemIndicator>
          <CheckIcon className={OVERLAY_CHECK_ICON_CLASS} />
        </ContextMenuPrimitive.ItemIndicator>
      </span>
      {children}
    </ContextMenuPrimitive.CheckboxItem>
  );
}

function ContextMenuRadioItem({
  className,
  children,
  ...props
}: React.ComponentProps<typeof ContextMenuPrimitive.RadioItem>) {
  return (
    <ContextMenuPrimitive.RadioItem
      data-slot="context-menu-radio-item"
      className={cn(OVERLAY_INDICATOR_ITEM_CLASS, className)}
      {...props}
    >
      <span className={OVERLAY_INDICATOR_SLOT_CLASS}>
        <ContextMenuPrimitive.ItemIndicator>
          <CircleIcon className="size-2 fill-current" />
        </ContextMenuPrimitive.ItemIndicator>
      </span>
      {children}
    </ContextMenuPrimitive.RadioItem>
  );
}

function ContextMenuLabel({
  className,
  inset,
  ...props
}: React.ComponentProps<typeof ContextMenuPrimitive.Label> & {
  inset?: boolean;
}) {
  return (
    <ContextMenuPrimitive.Label
      data-slot="context-menu-label"
      data-inset={inset}
      className={cn(OVERLAY_LABEL_CLASS, className)}
      {...props}
    />
  );
}

function ContextMenuSeparator({
  className,
  ...props
}: React.ComponentProps<typeof ContextMenuPrimitive.Separator>) {
  return (
    <ContextMenuPrimitive.Separator
      data-slot="context-menu-separator"
      className={cn(OVERLAY_SEPARATOR_CLASS, className)}
      {...props}
    />
  );
}

function ContextMenuFooter({ className, ...props }: React.ComponentProps<"p">) {
  return (
    <p data-slot="context-menu-footer" className={cn(OVERLAY_FOOTER_CLASS, className)} {...props} />
  );
}

function ContextMenuShortcut({ className, ...props }: React.ComponentProps<"span">) {
  return (
    <span
      data-slot="context-menu-shortcut"
      className={cn(OVERLAY_SHORTCUT_CLASS, className)}
      {...props}
    />
  );
}

export {
  ContextMenu,
  ContextMenuTrigger,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuCheckboxItem,
  ContextMenuRadioItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuFooter,
  ContextMenuShortcut,
  ContextMenuGroup,
  ContextMenuPortal,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuRadioGroup,
};
