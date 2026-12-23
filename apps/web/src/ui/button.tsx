import type { ButtonSize, ButtonVariant } from "@sigo/design-tokens";
import { cva, type VariantProps } from "class-variance-authority";
import * as React from "react";

import { cn } from "./lib/utils.ts";
import { Spinner } from "./spinner.tsx";

function ButtonSpinner() {
  return <Spinner className="size-4" />;
}

// Shared vocabulary comes from design-tokens type contracts: any missing shared name fails tsc.
// There is no `accent` button on Web: the accent is for links, selection and focus (decision 0170).
// `float` is a Web-only elevated capsule (`surface-popover` + `elevation-rest` + 0.5px `line-hair`) for floating terminal controls and inset pane state bars (decisions 0055/0056).
const VARIANT_CLASS = {
  primary: "bg-fill-primary text-fg-on-primary hover:bg-fill-primary/90",
  secondary: "bg-fill-regular text-fg hover:bg-fill-regular/80",
  float:
    "bg-surface-popover text-fg shadow-rest ring-[0.5px] ring-line-hair hover:bg-surface-modal",
  outline: "border border-line text-fg hover:bg-fill-strong hover:text-fg",
  ghost: "text-fg hover:bg-fill-strong hover:text-fg",
  link: "text-accent underline-offset-4 hover:underline",
  destructive: "bg-danger text-fg-on-danger hover:bg-danger/90",
} satisfies Record<Exclude<ButtonVariant, "accent"> | "float", string>;

const SIZE_CLASS = {
  small: "h-6.5 gap-1 px-2.5 py-1 text-label leading-[18px] [&_svg:not([class*='size-'])]:size-4",
  regular:
    "h-8.5 gap-1 px-3.5 py-1.5 text-label leading-[18px] [&_svg:not([class*='size-'])]:size-4",
  large: "h-10 gap-2 px-4.5 text-body leading-[22px] [&_svg:not([class*='size-'])]:size-5",
} satisfies Record<ButtonSize, string>;

const ICON_ONLY_CLASS = {
  small: "size-6.5 p-0",
  regular: "size-8.5 p-0",
  large: "size-10 p-0",
} satisfies Record<ButtonSize, string>;

// Decision 0056: buttons are always pill-shaped; no corner radius variants.
const buttonVariants = cva(
  "inline-flex shrink-0 cursor-pointer items-center justify-center rounded-capsule font-medium whitespace-nowrap transition-all outline-none focus-visible:border-line-focus focus-visible:ring-[3px] focus-visible:ring-line-focus/50 active:not-aria-[haspopup]:translate-y-px disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0",
  {
    variants: {
      variant: VARIANT_CLASS,
      size: SIZE_CLASS,
      iconOnly: { true: "", false: "" },
    },
    compoundVariants: (["small", "regular", "large"] as const satisfies readonly ButtonSize[]).map(
      (size) => ({
        size,
        iconOnly: true,
        className: ICON_ONLY_CLASS[size],
      }),
    ),
    defaultVariants: {
      variant: "secondary",
      size: "regular",
      iconOnly: false,
    },
  },
);

const Button = React.forwardRef<
  HTMLButtonElement,
  React.ComponentPropsWithoutRef<"button"> &
    VariantProps<typeof buttonVariants> & {
      loading?: boolean;
      leftIcon?: React.ReactNode;
      rightIcon?: React.ReactNode;
    }
>(
  (
    {
      className,
      variant = "secondary",
      size = "regular",
      iconOnly = false,
      loading = false,
      leftIcon,
      rightIcon,
      disabled,
      children,
      ...props
    },
    ref,
  ) => {
    return (
      <button
        ref={ref}
        data-slot="button"
        data-variant={variant}
        data-size={size}
        data-icon-only={iconOnly || undefined}
        aria-busy={loading || undefined}
        disabled={disabled || loading}
        className={cn(buttonVariants({ variant, size, iconOnly, className }))}
        {...props}
      >
        {loading ? <ButtonSpinner /> : leftIcon}
        {children}
        {!loading && rightIcon}
      </button>
    );
  },
);
Button.displayName = "Button";

export { Button, buttonVariants };
