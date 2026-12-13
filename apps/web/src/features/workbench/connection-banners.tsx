import { AlertTriangle } from "lucide-react";

import { Button } from "../../ui/index.ts";

export function WorkbenchConnectionBanner({
  warning,
  scope,
  retrying,
  onRetry,
}: {
  warning: boolean;
  scope: "client_transport" | "local_core" | "pane_stream";
  retrying: boolean;
  onRetry: () => void;
}) {
  if (!warning)
    return (
      <div
        role="status"
        data-slot="workbench-connection-banner"
        data-scope={scope}
        className="absolute top-2 left-1/2 w-max max-w-full -translate-x-1/2 rounded-capsule bg-surface-popover px-3.5 py-1.5 text-body-sm text-fg-muted shadow-lift"
      >
        Reconnecting…
      </div>
    );
  return (
    <section
      aria-label="Could not reconnect"
      data-slot="workbench-connection-banner"
      data-scope={scope}
      className="pointer-events-auto absolute top-2 left-1/2 flex w-[min(35rem,calc(100%-2rem))] -translate-x-1/2 flex-wrap items-center gap-3 rounded-card bg-surface-popover p-panel-p text-body shadow-lift"
    >
      <AlertTriangle aria-hidden="true" className="size-4.5 flex-none text-danger" />
      <div role="alert" className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="font-semibold">Could not reconnect</span>
        <span className="text-body-sm text-fg-muted">
          {scope === "pane_stream"
            ? "Retry to reconnect the interrupted terminals."
            : "Sigo will keep trying to reach this computer."}
        </span>
      </div>
      <Button type="button" size="small" variant="accent" disabled={retrying} onClick={onRetry}>
        Retry
      </Button>
    </section>
  );
}
