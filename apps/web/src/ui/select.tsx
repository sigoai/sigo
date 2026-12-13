import { cva, type VariantProps } from "class-variance-authority";
import { ChevronDownIcon } from "lucide-react";
import { Select as SelectPrimitive } from "radix-ui";
import * as React from "react";

import { cn } from "./lib/utils.ts";
import {
  SelectContent,
  SelectItem,
  SelectLabel,
  SelectScrollDownButton,
  SelectScrollUpButton,
  SelectSeparator,
  type SelectContentProps,
} from "./select-overlay.tsx";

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
export type { SelectContentProps, SelectOption, SelectProps };
