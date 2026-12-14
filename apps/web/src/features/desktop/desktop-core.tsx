import { coreDisplayName, type CoreCandidate, type CoreState } from "@sigo/environment/contract";
import { useState } from "react";

import {
  Alert,
  AlertDescription,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  INSET_GROUP_CLASS,
  Spinner,
} from "../../ui/index.ts";
import { reconnectEnvironmentProjection } from "../environment/environment-projection.ts";
import {
  useLocalClient,
  useLocalCore,
  useSelectCore,
} from "../environment/use-local-environment.ts";

// Local core selection: General settings card ("Connected to local herdr-core" and "Change", or
// unreachable state with "Find again" and "Choose core") and "Use another socket" on
// DeskStateCoreLost (see desktop-core-lost.tsx). Shared between Desktop and local browser:
// candidates come from the local Host daemon scan (`/api/core`); once selected, Host daemon persists
// the choice and switches to the new core without restarting the process, and the page reloads.

export function sourceSockets(core: CoreState) {
  return core.current.source.sockets;
}

function candidateDetail(candidate: CoreCandidate | undefined) {
  if (!candidate) return "";
  return candidate.state === "reachable"
    ? `${candidate.terminals} ${candidate.terminals === 1 ? "terminal" : "terminals"}`
    : "not responding";
}

/** Core picker dialog: lists locally discovered cores and saves the chosen one. */
export function CorePicker({
  core,
  open,
  onOpenChange,
}: {
  core: CoreState;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const select = useSelectCore();
  const current = new Set(sourceSockets(core));
  let failure = "";
  if (select.isError) failure = "Could not save selection. Please try again.";
  else if (select.data === "explicit")
    failure = "Core is set by HC_SOCKET. Unset this environment variable before changing.";
  else if (select.data === "not_found")
    failure = "This core is no longer running on this computer. Choose another one.";
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="default" className="flex flex-col gap-4">
        <DialogTitle className="text-title font-semibold">Choose core</DialogTitle>
        <DialogDescription className="text-body text-fg-muted">
          This computer switches to the selected core, and this choice is kept after restarting
          Sigo.
        </DialogDescription>
        {core.candidates.length === 0 ? (
          <p className="m-0 text-fg-muted">
            No local herdr-core found. Run <code>hc server start</code> in a terminal, then open
            this dialog again.
          </p>
        ) : (
          <ul aria-label="Local core" className="m-0 flex list-none flex-col gap-2 p-0">
            {core.candidates.map((candidate) => {
              const inUse = current.has(candidate.socket) && core.current.source.kind !== "scanned";
              return (
                <li
                  key={candidate.socket}
                  aria-label={coreDisplayName(candidate.socket)}
                  className="flex items-center gap-3 rounded-card border border-line bg-surface-sidebar px-3.5 py-3"
                >
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="font-medium">{coreDisplayName(candidate.socket)}</span>
                    <span className="truncate font-mono text-body-sm text-fg-muted">
                      {candidate.socket}
                    </span>
                    <span className="text-body-sm text-fg-muted">{candidateDetail(candidate)}</span>
                  </span>
                  {inUse ? (
                    <span className="text-body-sm text-fg-muted">In use</span>
                  ) : (
                    <Button
                      type="button"
                      size="small"
                      variant="secondary"
                      disabled={select.isPending || candidate.state !== "reachable"}
                      onClick={() => select.mutate(candidate.socket)}
                    >
                      Use
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {select.isPending && (
          <span className="flex items-center gap-2 text-fg-muted">
            <Spinner />
            Switching…
          </span>
        )}
        {failure && (
          <Alert variant="destructive">
            <AlertDescription>{failure}</AlertDescription>
          </Alert>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** General settings card: connected core with "Change", or unreachable core with "Find again" and "Choose core". */
export function DesktopCoreCard() {
  const query = useLocalCore();
  const localClient = useLocalClient();
  const core = query.data;
  const [picking, setPicking] = useState(false);
  if (!core) return null;
  const sockets = sourceSockets(core);
  const [first] = sockets;
  const explicit = core.current.source.kind === "explicit";
  if (core.current.state !== "reachable") {
    const title =
      sockets.length === 0
        ? "herdr-core not found"
        : sockets.length === 1 && first
          ? `${coreDisplayName(first)} not responding`
          : `${sockets.length} cores not responding`;
    const detail = explicit
      ? "Set by HC_SOCKET · not responding"
      : "Start herdr-core, or choose another core.";
    return (
      <section aria-label="Local core" className="flex flex-col gap-2 text-body">
        <h2 className="m-0 pl-3 text-label font-semibold text-fg-subtle">Local core</h2>
        <div className={`${INSET_GROUP_CLASS} flex items-center gap-3 px-panel-p py-3`}>
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="font-medium">{title}</span>
            <span className="text-body-sm text-fg-muted">{detail}</span>
          </span>
          <div className="flex flex-none items-center gap-2">
            <Button
              type="button"
              variant="secondary"
              size="small"
              disabled={query.isFetching}
              onClick={() => {
                void query.refetch();
                if (localClient) void reconnectEnvironmentProjection(localClient, { force: true });
              }}
            >
              Find again
            </Button>
            {!explicit && (
              <Button
                type="button"
                variant="link"
                size="small"
                onClick={() => {
                  void query.refetch();
                  setPicking(true);
                }}
              >
                Choose core
              </Button>
            )}
          </div>
        </div>
        {!explicit && <CorePicker core={core} open={picking} onOpenChange={setPicking} />}
      </section>
    );
  }
  const terminals = core.candidates
    .filter((candidate) => sockets.includes(candidate.socket))
    .map((candidate) =>
      sockets.length === 1
        ? candidateDetail(candidate)
        : `${coreDisplayName(candidate.socket)} ${candidateDetail(candidate)}`,
    );
  return (
    <section aria-label="Local core" className="flex flex-col gap-2 text-body">
      <h2 className="m-0 pl-3 text-label font-semibold text-fg-subtle">
        Connected to local herdr-core
      </h2>
      <div className={`${INSET_GROUP_CLASS} flex items-center gap-3 px-panel-p py-3`}>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="font-medium">
            {sockets.length === 1 && first ? coreDisplayName(first) : `${sockets.length} cores`}
          </span>
          <span className="text-body-sm text-fg-muted">
            {[explicit ? "Set by HC_SOCKET" : "", ...terminals].filter(Boolean).join(" · ")}
          </span>
        </span>
        {!explicit && (
          <Button
            type="button"
            variant="link"
            size="small"
            onClick={() => {
              void query.refetch();
              setPicking(true);
            }}
          >
            Change
          </Button>
        )}
      </div>
      {!explicit && <CorePicker core={core} open={picking} onOpenChange={setPicking} />}
    </section>
  );
}
