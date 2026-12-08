import { cva, type VariantProps } from "class-variance-authority";
import { CheckIcon, ChevronDownIcon, ChevronUpIcon } from "lucide-react";
import { Select as SelectPrimitive } from "radix-ui";
import * as React from "react";

import { cn } from "./lib/utils.ts";

// Overlay surface and item styles come from the overlay contract; inlined here until SIGO-17 migrates full overlay components.
const OVERLAY_CONTENT_CLASS =
  "bg-surface-popover text-fg-on-popover border-line-overlay shadow-overlay z-(--z-overlay) border outline-hidden rounded-card p-1.5 [--line:var(--line-overlay-divider)]";
const OVERLAY_ITEM_BASE_CLASS =
  "rounded-inner relative flex cursor-pointer items-center gap-1.5 px-2.5 py-1.5 text-fg-muted text-body-lg font-medium outline-hidden select-none [&_svg:not([class*='text-'])]:text-fg-muted [&_svg]:pointer-events-none [&_svg]:shrink-0";
const OVERLAY_ITEM_CLASS = cn(
  OVERLAY_ITEM_BASE_CLASS,
  "focus:bg-fill-strong focus:text-fg focus:[&_svg:not([class*='text-'])]:text-fg",
  "data-[selected]:font-bold data-[selected]:text-fill-primary",
  "data-[state=checked]:font-bold data-[state=checked]:text-fill-primary",
  "data-[disabled]:pointer-events-none data-[disabled]:text-fg-muted data-[disabled]:opacity-50",
);
const OVERLAY_LABEL_CLASS = "px-2.5 py-1.5 data-[inset]:pl-8";
const OVERLAY_SEPARATOR_CLASS = "bg-line -mx-1.5 my-1 h-px";
const OVERLAY_CHECK_ITEM_CLASS = "pr-8";
const OVERLAY_CHECK_SLOT_CLASS =
  "pointer-events-none absolute right-2 flex size-4 items-center justify-center";
const OVERLAY_CHECK_ICON_CLASS = "size-4 text-current";
const OVERLAY_ANIMATION_CLASS =
  "data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95";

type SelectOption = {
  value: string;
  label: React.ReactNode;
  displayLabel?: React.ReactNode;
  disabled?: boolean;
};

type SelectChangeEvent = {
  target: {
    value: string;
  };
};

type SelectContentProps = React.ComponentProps<typeof SelectPrimitive.Content> & {
  viewportClassName?: string;
  disableMobileSheet?: boolean;
  disableScroll?: boolean;
};

type SelectProps = Omit<React.ComponentProps<typeof SelectPrimitive.Root>, "onValueChange"> & {
  onValueChange?: React.ComponentProps<typeof SelectPrimitive.Root>["onValueChange"];
  options?: SelectOption[];
  onChange?: (event: SelectChangeEvent) => void;
  hasError?: boolean;
  className?: string;
  selectContentClassName?: string;
  selectItemClassName?: string;
  contentProps?: SelectContentProps;
  triggerEvent?: string;
  placeholder?: string;
  label?: React.ReactNode;
};

function Select({
  children,
  options,
  onValueChange,
  onChange,
  open,
  onOpenChange,
  value,
  hasError,
  className,
  selectContentClassName,
  selectItemClassName,
  contentProps,
  triggerEvent,
  placeholder,
  label,
  ...props
}: SelectProps) {
  const [internalOpen, setInternalOpen] = React.useState(false);
  const closeTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const hasOptions = Array.isArray(options);
  const openControlled = open !== undefined;
  const hoverTrigger = triggerEvent === "mouseenter";

  function clearCloseTimer() {
    if (!closeTimerRef.current) {
      return;
    }
    clearTimeout(closeTimerRef.current);
    closeTimerRef.current = null;
  }

  React.useEffect(() => {
    const timer = closeTimerRef;
    return () => {
      if (timer.current) {
        clearTimeout(timer.current);
      }
    };
  }, []);

  function handleOpenChange(nextOpen: boolean) {
    if (!openControlled) {
      setInternalOpen(nextOpen);
    }
    onOpenChange?.(nextOpen);
  }

  function handleValueChange(nextValue: string) {
    onValueChange?.(nextValue);
    onChange?.({
      target: {
        value: nextValue,
      },
    });
  }

  if (!hasOptions) {
    return (
      <SelectPrimitive.Root
        data-slot="select"
        {...(open !== undefined && { open })}
        {...(onOpenChange !== undefined && { onOpenChange })}
        {...(value !== undefined && { value })}
        onValueChange={handleValueChange}
        {...props}
      >
        {children}
      </SelectPrimitive.Root>
    );
  }

  let resolvedOpen = open;
  if (!openControlled) {
    resolvedOpen = internalOpen;
  }

  const triggerHoverProps: React.ComponentProps<typeof SelectPrimitive.Trigger> = {};
  const contentHoverProps: React.ComponentProps<typeof SelectPrimitive.Content> = {};

  if (hoverTrigger) {
    triggerHoverProps.onMouseEnter = () => {
      clearCloseTimer();
      if (resolvedOpen) {
        return;
      }
      handleOpenChange(true);
    };
    triggerHoverProps.onMouseMove = () => {
      clearCloseTimer();
    };
    triggerHoverProps.onMouseLeave = () => {
      clearCloseTimer();
      closeTimerRef.current = setTimeout(() => {
        handleOpenChange(false);
      }, 1000);
    };
    contentHoverProps.onMouseEnter = () => {
      clearCloseTimer();
    };
    contentHoverProps.onMouseMove = () => {
      clearCloseTimer();
    };
    contentHoverProps.onMouseLeave = () => {
      clearCloseTimer();
      closeTimerRef.current = setTimeout(() => {
        handleOpenChange(false);
      }, 200);
    };
  }

  const selectedOption = options?.find((option) => option.value === value);
  let selectedLabel: React.ReactNode;
  if (selectedOption) {
    selectedLabel = selectedOption.label;
    if (selectedOption.displayLabel !== undefined) {
      selectedLabel = selectedOption.displayLabel;
    }
  }

  let errorState = "";
  if (hasError) {
    errorState = "on";
  }

  let resolvedContentProps: SelectContentProps = {
    disableMobileSheet: true,
  };
  if (contentProps) {
    resolvedContentProps = {
      ...resolvedContentProps,
      ...contentProps,
    };
  }
  const {
    className: contentPropsClassName,
    viewportClassName,
    ...restContentProps
  } = resolvedContentProps;

  return (
    <SelectPrimitive.Root
      data-slot="select"
      {...(resolvedOpen !== undefined && { open: resolvedOpen })}
      onOpenChange={handleOpenChange}
      {...(value !== undefined && { value })}
      onValueChange={handleValueChange}
      {...props}
    >
      <SelectTrigger
        data-error={errorState}
        aria-label={typeof label === "string" ? label : undefined}
        className={className}
        {...triggerHoverProps}
      >
        <SelectValue placeholder={placeholder}>{selectedLabel}</SelectValue>
      </SelectTrigger>
      <SelectContent
        className={cn(selectContentClassName, contentPropsClassName)}
        {...(viewportClassName !== undefined && { viewportClassName })}
        {...contentHoverProps}
        {...restContentProps}
      >
        {options?.map((option) => (
          <SelectItem
            key={option.value}
            value={option.value}
            {...(option.disabled !== undefined && { disabled: option.disabled })}
            {...(selectItemClassName !== undefined && { className: selectItemClassName })}
          >
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </SelectPrimitive.Root>
  );
}

function SelectGroup({ className, ...props }: React.ComponentProps<typeof SelectPrimitive.Group>) {
  return (
    <SelectPrimitive.Group
      data-slot="select-group"
      className={cn("scroll-my-1", className)}
      {...props}
    />
  );
}

function SelectValue({ ...props }: React.ComponentProps<typeof SelectPrimitive.Value>) {
  return <SelectPrimitive.Value data-slot="select-value" {...props} />;
}

const selectTriggerVariants = cva(
  "flex w-full cursor-pointer items-center justify-between gap-1.5 px-2 py-2 text-body whitespace-nowrap text-fg transition-colors outline-none select-none focus-visible:ring-4 focus-visible:ring-line-focus/50 disabled:cursor-not-allowed disabled:opacity-50 data-[placeholder]:text-fg-muted data-[size=default]:h-10 data-[size=sm]:h-7 data-[size=sm]:rounded-capsule *:data-[slot=select-value]:line-clamp-1 *:data-[slot=select-value]:flex *:data-[slot=select-value]:items-center *:data-[slot=select-value]:gap-1.5 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        unstyled: ["rounded-capsule bg-transparent", "hover:bg-fill-strong"],
        bordered: [
          "rounded-capsule border border-line-input bg-transparent px-3 py-[9px]",
          "hover:bg-surface-card",
        ],
        filled: ["rounded-capsule bg-fill-regular px-3", "hover:bg-fill-strong"],
      },
    },
    defaultVariants: {
      variant: "unstyled",
    },
  },
);

function SelectTrigger({
  className,
  variant,
  size = "none",
  hideIcon = false,
  children,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Trigger> &
  VariantProps<typeof selectTriggerVariants> & {
    size?: "sm" | "default" | "none";
    hideIcon?: boolean;
  }) {
  return (
    <SelectPrimitive.Trigger
      data-slot="select-trigger"
      data-size={size}
      className={cn(selectTriggerVariants({ variant }), className)}
      {...props}
    >
      {children}
      {!hideIcon && (
        <SelectPrimitive.Icon asChild>
          <ChevronDownIcon className="pointer-events-none size-4 text-fg-muted" />
        </SelectPrimitive.Icon>
      )}
    </SelectPrimitive.Trigger>
  );
}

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
}: React.ComponentProps<typeof SelectPrimitive.Content> & {
  viewportClassName?: string;
  disableMobileSheet?: boolean;
  disableScroll?: boolean;
}) {
  return (
    <SelectPrimitive.Portal>
      <SelectPrimitive.Content
        data-slot="select-content"
        data-mobile-sheet-disabled={disableMobileSheet || undefined}
        className={cn(
          OVERLAY_CONTENT_CLASS,
          "relative overflow-x-hidden overflow-y-auto px-0 duration-100",
          OVERLAY_ANIMATION_CLASS,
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
      className={cn(OVERLAY_LABEL_CLASS, "text-label text-fg-muted", className)}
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
        "w-full rounded-none [&_svg:not([class*='size-'])]:size-4 *:[span]:last:flex *:[span]:last:w-full *:[span]:last:items-center *:[span]:last:gap-2",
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
      className={cn(OVERLAY_SEPARATOR_CLASS, "pointer-events-none mx-0", className)}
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
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectScrollDownButton,
  SelectScrollUpButton,
  SelectSeparator,
  SelectTrigger,
  selectTriggerVariants,
  SelectValue,
};
export type { SelectOption, SelectProps };
