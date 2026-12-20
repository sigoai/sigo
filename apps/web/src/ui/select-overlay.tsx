import { CheckIcon, ChevronDownIcon, ChevronUpIcon } from "lucide-react";
import { Select as SelectPrimitive } from "radix-ui";
import * as React from "react";

import {
  OVERLAY_CHECK_ICON_CLASS,
  OVERLAY_CHECK_ITEM_CLASS,
  OVERLAY_CHECK_SLOT_CLASS,
  OVERLAY_ITEM_CLASS,
  OVERLAY_LABEL_CLASS,
  OVERLAY_SEPARATOR_CLASS,
  overlayContentVariants,
} from "./lib/overlay-shell.ts";
import { cn } from "./lib/utils.ts";

// Selects open without the menus' slide, so only the fade and zoom are shared.
const SELECT_ANIMATION_CLASS =
  "data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95";

export type SelectContentProps = React.ComponentProps<typeof SelectPrimitive.Content> & {
  viewportClassName?: string;
  disableMobileSheet?: boolean;
  disableScroll?: boolean;
};

function SelectContent({
  className,
  children,
  position = "popper",
  align = "center",
  sideOffset = 4,
  viewportClassName,
  disableMobileSheet,
  disableScroll = false,
  ...props
}: SelectContentProps) {
  return (
    <SelectPrimitive.Portal>
      <SelectPrimitive.Content
        data-slot="select-content"
        data-mobile-sheet-disabled={disableMobileSheet || undefined}
        className={cn(
          overlayContentVariants(),
          "relative overflow-x-hidden overflow-y-auto duration-100",
          SELECT_ANIMATION_CLASS,
          "max-h-(--radix-select-content-available-height) min-w-32 origin-(--radix-select-content-transform-origin)",
          position === "popper" && "min-w-(--radix-select-trigger-width)",
          className,
        )}
        position={position}
        align={align}
        sideOffset={sideOffset}
        {...props}
      >
        {!disableScroll && <SelectScrollUpButton />}
        <SelectPrimitive.Viewport
          data-position={position}
          className={cn(
            position === "popper" && "h-(--radix-select-trigger-height) w-full scroll-my-1",
            viewportClassName,
          )}
        >
          {children}
        </SelectPrimitive.Viewport>
        {!disableScroll && <SelectScrollDownButton />}
      </SelectPrimitive.Content>
    </SelectPrimitive.Portal>
  );
}

function SelectLabel({ className, ...props }: React.ComponentProps<typeof SelectPrimitive.Label>) {
  return (
    <SelectPrimitive.Label
      data-slot="select-label"
      className={cn(OVERLAY_LABEL_CLASS, className)}
      {...props}
    />
  );
}

function SelectItem({
  className,
  children,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Item>) {
  return (
    <SelectPrimitive.Item
      data-slot="select-item"
      className={cn(
        OVERLAY_ITEM_CLASS,
        OVERLAY_CHECK_ITEM_CLASS,
        "w-full *:[span]:last:flex *:[span]:last:w-full *:[span]:last:items-center *:[span]:last:gap-2",
        className,
      )}
      {...props}
    >
      <span data-slot="select-indicator" className={OVERLAY_CHECK_SLOT_CLASS}>
        <SelectPrimitive.ItemIndicator>
          <CheckIcon className={OVERLAY_CHECK_ICON_CLASS} />
        </SelectPrimitive.ItemIndicator>
      </span>
      <SelectPrimitive.ItemText>{children}</SelectPrimitive.ItemText>
    </SelectPrimitive.Item>
  );
}

function SelectSeparator({
  className,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Separator>) {
  return (
    <SelectPrimitive.Separator
      data-slot="select-separator"
      className={cn(OVERLAY_SEPARATOR_CLASS, "pointer-events-none", className)}
      {...props}
    />
  );
}

function SelectScrollUpButton({
  className,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.ScrollUpButton>) {
  return (
    <SelectPrimitive.ScrollUpButton
      data-slot="select-scroll-up-button"
      className={cn(
        "z-10 flex cursor-default items-center justify-center bg-surface-popover py-1 [&_svg:not([class*='size-'])]:size-4",
        className,
      )}
      {...props}
    >
      <ChevronUpIcon />
    </SelectPrimitive.ScrollUpButton>
  );
}

function SelectScrollDownButton({
  className,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.ScrollDownButton>) {
  return (
    <SelectPrimitive.ScrollDownButton
      data-slot="select-scroll-down-button"
      className={cn(
        "z-10 flex cursor-default items-center justify-center bg-surface-popover py-1 [&_svg:not([class*='size-'])]:size-4",
        className,
      )}
      {...props}
    >
      <ChevronDownIcon />
    </SelectPrimitive.ScrollDownButton>
  );
}

export {
  SelectContent,
  SelectItem,
  SelectLabel,
  SelectScrollDownButton,
  SelectScrollUpButton,
  SelectSeparator,
};
