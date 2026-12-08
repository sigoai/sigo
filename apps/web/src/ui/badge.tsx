import { cva, type VariantProps } from "class-variance-authority";
import * as React from "react";

import { cn } from "./lib/utils.ts";

const badgeVariants = cva(
  "inline-flex w-fit shrink-0 items-center justify-center overflow-hidden rounded-capsule border border-transparent font-medium whitespace-nowrap [&_svg]:pointer-events-none [&_svg]:shrink-0",
  {
    variants: {
      size: {
        sm: "gap-0.5 px-2 py-0.5 text-label leading-[18px] [&_svg:not([class*='size-'])]:size-3",
        md: "gap-1 px-2.5 py-0.5 text-body leading-[22px] [&_svg:not([class*='size-'])]:size-3",
        lg: "gap-1 px-3 py-[3px] text-body leading-[22px] [&_svg:not([class*='size-'])]:size-3",
      },
    },
    defaultVariants: {
      size: "sm",
    },
  },
);

const variantColorStyles: Record<string, Record<string, string>> = {
  default: {
    default: "bg-fg/20 text-fg",
    brand: "bg-fill-primary/20 text-fill-primary",
    orange: "bg-status-attention/20 text-status-attention",
    green: "bg-status-done/20 text-status-done",
    accent: "bg-accent/20 text-accent",
    red: "bg-danger/20 text-danger",
  },
  secondary: {
    default: "bg-fill-regular border-line text-fg",
    brand: "bg-fill-primary/20 border-fill-primary text-fill-primary",
    orange: "bg-status-attention/20 border-status-attention text-status-attention",
    green: "bg-status-done/20 border-status-done text-status-done",
    accent: "bg-accent/20 border-accent text-accent",
    red: "bg-danger/20 border-danger text-danger",
  },
  outline: {
    default: "border-line text-fg",
    brand: "border-fill-primary text-fill-primary",
    orange: "border-status-attention text-status-attention",
    green: "border-status-done text-status-done",
    accent: "border-accent text-accent",
    red: "border-danger text-danger",
  },
};

type BadgeVariant = "default" | "secondary" | "outline";
type BadgeColor = "default" | "brand" | "orange" | "green" | "accent" | "red";

function Badge({
  className,
  variant = "default",
  color = "default",
  size = "sm",
  leftIcon,
  rightIcon,
  children,
  ...props
}: React.ComponentProps<"span"> &
  VariantProps<typeof badgeVariants> & {
    variant?: BadgeVariant;
    color?: BadgeColor;
    leftIcon?: React.ReactNode;
    rightIcon?: React.ReactNode;
  }) {
  const variantColorClass = variantColorStyles[variant]?.[color] ?? "";

  return (
    <span
      data-slot="badge"
      data-variant={variant}
      data-color={color}
      className={cn(badgeVariants({ size }), variantColorClass, className)}
      {...props}
    >
      {leftIcon}
      {children}
      {rightIcon}
    </span>
  );
}

export { Badge, badgeVariants };
