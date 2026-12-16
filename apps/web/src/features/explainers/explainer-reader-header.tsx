import { Link } from "@tanstack/react-router";
import { ChevronLeft, CloudOff, NotebookText, X } from "lucide-react";

import { Button, buttonVariants, cn } from "../../ui/index.ts";
import { explainerLink } from "./explainer-links.ts";

export interface InsetReaderControls {
  close: () => void;
  pin?: (() => void) | undefined;
}

export function ReaderTitle({ title, inset }: { title: string; inset: boolean }) {
  return inset ? (
    <>
      <NotebookText aria-hidden="true" className="size-4 shrink-0 text-fg-muted" />
      <h1 className="m-0 min-w-0 truncate text-body font-semibold">{title}</h1>
    </>
  ) : (
    <>
      <Link
        {...explainerLink()}
        aria-label="Back to Explainers"
        className={cn(
          buttonVariants({ size: "small", iconOnly: true, variant: "ghost" }),
          "size-7.5 text-fg-muted no-underline",
        )}
      >
        <ChevronLeft aria-hidden="true" />
      </Link>
      <nav
        aria-label="Explainer path"
        className="ms-0.5 flex min-w-0 items-center gap-2 text-body-lg"
      >
        <Link {...explainerLink()} className="shrink-0 text-fg-muted no-underline hover:underline">
          Explainers
        </Link>
        <span aria-hidden="true" className="text-fg-subtle">
          /
        </span>
        <h1 aria-current="page" className="m-0 min-w-0 truncate text-body-lg font-semibold">
          {title}
        </h1>
      </nav>
    </>
  );
}

export function ReaderPinButton({ onPin }: { onPin: () => void }) {
  return (
    <Button type="button" variant="secondary" size="small" onClick={onPin}>
      Open as pane{" "}
      <kbd aria-hidden="true" className="text-fg-muted">
        {"\u21b5"}
      </kbd>
    </Button>
  );
}

export function ReaderCloseButton({ inset }: { inset: InsetReaderControls }) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="small"
      iconOnly
      aria-label={inset.pin ? "Close Peek" : "Close pane"}
      onClick={inset.close}
    >
      <X aria-hidden="true" />
    </Button>
  );
}

export function ReaderOfflineStatus({ saved }: { saved: boolean }) {
  return (
    <span
      role="status"
      className="me-2 flex shrink-0 items-center gap-1.5 text-body-sm text-fg-muted"
    >
      <CloudOff className="size-3.5" aria-hidden="true" />
      Offline
      {saved && <span className="sr-only"> / Saved on this device</span>}
    </span>
  );
}
