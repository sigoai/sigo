import { cva, type VariantProps } from "class-variance-authority";
import * as React from "react";

import { cn } from "./lib/utils.ts";

// Input well (fill + border + focus border): capsule-shaped outlined well (ADR-0055); focus brightens border only without a colored ring.
const inputVariants = cva(
  [
    "flex w-full items-center gap-4 overflow-clip rounded-capsule transition-colors outline-none",
    "[&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-5",
  ],
  {
    variants: {
      variant: {
        default: "border border-line-well bg-fill-regular",
        inside: "border border-line-well bg-fill-regular",
        order: "border border-line-well bg-fill-regular",
        bare: "rounded-none border border-transparent",
      },
      size: {
        xs: "h-4 px-0 py-0 text-label leading-[18px]",
        sm: "h-[26px] px-2.5 py-1 text-label leading-[18px]",
        md: "h-10 px-4 text-body leading-[22px]",
        lg: "h-11 px-5 text-title leading-6",
      },
      align: {
        left: "text-left",
        center: "text-center",
      },
      destructive: {
        true: "border-danger focus-within:border-danger",
        false: "focus-within:border-line-well-focus",
      },
    },
    compoundVariants: [
      {
        variant: "inside",
        destructive: true,
        className: "bg-danger/10",
      },
    ],
    defaultVariants: {
      variant: "default",
      size: "md",
      align: "left",
      destructive: false,
    },
  },
);

type InputProps = Omit<React.ComponentPropsWithoutRef<"input">, "size"> &
  VariantProps<typeof inputVariants> & {
    /** Left icon. */
    leftIcon?: React.ReactNode;
    /** Trailing content (such as a dropdown selector). */
    suffix?: React.ReactNode;
    /** Label text. */
    label?: React.ReactNode;
    /** Hint text (shown in normal state). */
    hint?: React.ReactNode;
    /** Error text (takes precedence over hint; enables destructive styling when present). */
    error?: React.ReactNode;
  };

const Input = React.forwardRef<HTMLInputElement, InputProps>(
  (
    {
      className,
      variant = "default",
      size = "md",
      align = "left",
      destructive: destructiveProp = false,
      leftIcon,
      suffix,
      label,
      hint,
      error,
      disabled,
      id,
      style,
      ...props
    },
    ref,
  ) => {
    const generatedId = React.useId();
    const inputId = id ?? `${generatedId}-input`;
    const destructive = !!error || destructiveProp;
    const hasWrapper = !!label || !!hint || !!error;
    const message = error || hint;
    const messageId = `${inputId}-message`;

    const inputBox = (
      <div
        data-slot="input"
        data-disabled={disabled || undefined}
        className={cn(
          inputVariants({ variant, size, align, destructive }),
          disabled && "pointer-events-none opacity-50",
          !hasWrapper && className,
        )}
      >
        {leftIcon && <div className="shrink-0 text-fg-muted">{leftIcon}</div>}
        <input
          ref={ref}
          id={inputId}
          disabled={disabled}
          data-slot="input-control"
          aria-invalid={error ? true : undefined}
          aria-describedby={message ? messageId : undefined}
          style={
            {
              "--input-autofill-bg":
                variant === "bare" ? "transparent" : "var(--color-fill-regular)",
              ...style,
            } as React.CSSProperties
          }
          className={cn(
            "min-w-0 flex-1 bg-transparent outline-none",
            "text-fg placeholder:text-fg-muted",
            align === "center" && "text-center",
          )}
          {...props}
        />
        {suffix && <div className={cn("shrink-0", disabled && "opacity-20")}>{suffix}</div>}
      </div>
    );

    if (!hasWrapper) return inputBox;

    return (
      <div className={cn("flex w-full flex-col items-start gap-1", className)}>
        {label && (
          <label
            htmlFor={inputId}
            className={cn(
              "text-fg-muted",
              size === "lg" ? "text-body leading-[22px]" : "text-label leading-[18px]",
            )}
          >
            {label}
          </label>
        )}
        {inputBox}
        {message && (
          <p
            id={messageId}
            role={error ? "alert" : undefined}
            className={cn("text-label leading-[18px]", error ? "text-danger" : "text-fg-muted")}
          >
            {message}
          </p>
        )}
      </div>
    );
  },
);
Input.displayName = "Input";

export { Input, inputVariants };
export type { InputProps };
