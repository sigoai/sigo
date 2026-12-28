import { X } from "lucide-react";
import type * as React from "react";

import { Button } from "./button.tsx";
import { cn } from "./lib/utils.ts";

/** What a notice offers: text with the key that does the same, never filled (rule M8). */
export function NoticeButton({
  keys,
  className,
  children,
  ...props
}: Omit<React.ComponentPropsWithoutRef<typeof Button>, "variant" | "size"> & {
  readonly keys?: string | undefined;
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="small"
      className={cn("h-7 gap-1.5 px-3 hover:bg-fill-hover", className)}
      {...props}
    >
      {children}
      {keys && (
        <kbd aria-hidden="true" className="font-sans text-caption font-normal text-fg-subtle">
          {keys}
        </kbd>
      )}
    </Button>
  );
}

/**
 * What a notice looks like (decision 0223): one line in a capsule, or a card when a line explains it.
 * Its frame is the one of the card in a chat. Whoever shows it says where it stands.
 */
export function NoticeCard({
  text,
  detail,
  role,
  onClose,
  className,
  children,
  ...props
}: Omit<React.ComponentPropsWithoutRef<"div">, "role"> & {
  readonly text: React.ReactNode;
  readonly detail?: React.ReactNode;
  /** For the words only, so that a screen reader does not read the buttons with them. */
  readonly role?: "status" | "alert" | undefined;
  /** Closes it by hand. Only for a notice that also leaves by itself. */
  readonly onClose?: (() => void) | undefined;
}) {
  return (
    <div
      {...props}
      className={cn(
        "flex min-h-9 w-max max-w-[min(--spacing(140),100%-2rem)] items-center gap-1 bg-surface-popover pr-4 pl-4 text-body text-fg-on-popover shadow-composer-focus",
        detail ? "rounded-panel py-2 has-[button]:pr-2" : "rounded-capsule py-1 has-[button]:pr-1",
        className,
      )}
    >
      <div role={role} className="mr-1 flex min-w-0 flex-col gap-px wrap-anywhere">
        <span className="font-medium">{text}</span>
        {detail && <span className="text-label text-fg-muted">{detail}</span>}
      </div>
      {children}
      {onClose && (
        <Button
          type="button"
          variant="ghost"
          size="small"
          iconOnly
          aria-label="Close message"
          className="size-7 text-fg-muted hover:bg-fill-hover hover:text-fg"
          onClick={onClose}
        >
          <X aria-hidden="true" className="size-3" />
        </Button>
      )}
    </div>
  );
}
