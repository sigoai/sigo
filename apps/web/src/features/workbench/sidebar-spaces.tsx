import { formatCloudEnvironmentStatusLabel } from "@sigo/cloud-environments/headless";
import { queryKeys } from "@sigo/state/react";
import type { InboxEntry } from "@sigo/terminals/contract";
import { useMutation, useQueries, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Cloud, GitBranch, Pencil, Plus } from "lucide-react";
import { useRef, useState, type KeyboardEvent } from "react";

import {
  Button,
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
  InitialTile,
  StatusDot,
  toast,
} from "../../ui/index.ts";
import { environmentKey, reconnectRemoteEnvironment } from "../environment/environment-api.ts";
import { reconnectEnvironmentProjection } from "../environment/environment-projection.ts";
import {
  computerSpaces,
  machineStatusText,
  spaceOrder,
  type ComputerSpace,
} from "./computer-spaces.ts";
import type { Computer, ComputerStatus } from "./computers.ts";
import { useCreateSpaceAction } from "./create-space.ts";
import { isDirectoryStale } from "./directory-freshness.ts";
import { useFocusReturn } from "./focus-return.ts";
import { useFocusedTerminal, useFocusedTerminalCwd } from "./focused-terminal.ts";
import { editLayout, layoutQuery, mergeLayoutView, type LayoutView } from "./layout-api.ts";
import { layoutReadable } from "./layout-status.ts";
import { useSpaceRowSelected } from "./pending-choice.ts";
import { consumeFocusKey } from "./shortcuts.ts";
import { useSpaceOrdering } from "./space-order.ts";
import { spaceTargetCore } from "./space-target.ts";
import { tabStatus } from "./tab-status.ts";
import { opensHere, useOpenScene } from "./use-open-scene.ts";
import { useSpaceChosen } from "./use-workbench-selection.ts";
import { useComputerClient } from "./workbench-context.ts";
import { spaceLink } from "./workbench-links.ts";
import { WorktreeDialog } from "./worktree-entry.tsx";

// Computer group in the sidebar Spaces section (MainCards board): header shows online dot, Computer name, worktree entry, and `+`; below is the merged list of Spaces across cores on this Computer.
// After signing in to an Account, one group per Computer (SIGO-112): when remote goes offline, header switches to an offline dot while already-loaded Spaces remain listed.
// SIGO-198: only list real Spaces from the shared layout; linked worktree Spaces indent under the repository's first main checkout Space.

type Selection = { coreId: string; spaceId: string };

/** Whether a core on this Computer should keep layout push and polling active: skip offline Computers and disconnected Machine targets. */
function coreLayoutReadable(
  status: ComputerStatus,
  core: { machine?: { state: string } | undefined },
) {
  return layoutReadable(status, core.machine);
}

/** Group header status dot: green for online, gray for offline, amber for waiting approval; refused also shows offline with a reason alongside. */
const HEADER: Record<ComputerStatus, { dot: "done" | "idle" | "attention"; label: string }> = {
  online: { dot: "done", label: "Online" },
  offline: { dot: "idle", label: "Offline" },
  approval: { dot: "attention", label: "Waiting for approval on this computer" },
  refused: { dot: "idle", label: "Unable to access" },
};

const EMPTY_INBOX: readonly InboxEntry[] = [];

export function ComputerSpaces({
  computer,
  inboxEntries = EMPTY_INBOX,
  selected,
}: {
  computer: Computer;
  /** Inbox entries for this computer, used to show aggregated status dots on nested worktree Space rows (DeskShell board). */
  inboxEntries?: readonly InboxEntry[];
  /** Default Space computed once by the outer shell and fed to both sidebar and main area so they never pick differently (SIGO-195 review A7). */
  selected: Selection | undefined;
}) {
  const { environmentId, directory, status } = computer;
  const cores = directory?.cores ?? [];
  const client = useComputerClient(environmentId);
  const openWorkbench = useOpenScene();
  const layouts = useQueries({
    queries: cores.map((core) =>
      layoutQuery(
        client,
        core.coreId,
        (computer.current || computer.local) && coreLayoutReadable(status, core),
      ),
    ),
  });
  const queryClient = useQueryClient();
  const createSpace = useCreateSpaceAction();
  const [worktreeOpen, setWorktreeOpen] = useState(false);
  // Focus before opening the worktree dialog: restore on Esc/cancel, matching the new-terminal dialog (SIGO-195 review A3).
  const worktreeFocus = useFocusReturn();
  // After refusal, the group header stops polling on its own; retrying here clears the refused pending approval, reloads this Computer's directory, and reconnects.
  async function retry() {
    const authorized = client.access?.signal.aborted
      ? await reconnectRemoteEnvironment(client)
      : client;
    await reconnectEnvironmentProjection(authorized, { force: true });
    await queryClient.invalidateQueries({
      queryKey: queryKeys.environment(environmentKey(authorized.target), "terminals"),
    });
  }
  const spaces = computerSpaces(
    cores,
    layouts.map(({ data }) => data),
  );
  // Aggregated highest-priority status per Space (`attention` > `active`) for nested worktree rows (DeskShell board).
  const spaceStatus = new Map<string, "attention" | "active">();
  cores.forEach((core, index) => {
    const view = layouts[index]?.data?.value;
    if (!view) return;
    for (const item of view.spaces) {
      let best: "attention" | "active" | undefined;
      for (const tab of item.tabs) {
        const group = tabStatus(tab.root, { environmentId, coreId: core.coreId }, inboxEntries);
        if (group === "attention") {
          best = "attention";
          break;
        }
        if (group === "active") best = "active";
      }
      if (best) spaceStatus.set(`${core.coreId}/${item.id}`, best);
    }
  });
  const renameSpace = useMutation({
    mutationFn: async ({
      coreId,
      spaceId,
      name,
    }: {
      coreId: string;
      spaceId: string;
      name: string;
    }) => {
      const view = layouts[cores.findIndex((core) => core.coreId === coreId)]?.data;
      if (!view) throw new Error("Layout is not loaded yet");
      return editLayout(client, coreId, view.version, { kind: "rename", spaceId, name });
    },
    onSuccess: (next, { coreId }) => {
      queryClient.setQueryData<LayoutView>(layoutQuery(client, coreId).queryKey, (current) =>
        mergeLayoutView(current, next),
      );
    },
    onError: (_error, variables) => {
      toast.error("Could not rename Space. Please try again.", {
        action: {
          label: "Retry",
          onClick: () => renameSpace.mutate(variables),
        },
      });
    },
  });
  // Write grouped order back to shared layout (SIGO-198): Herdr App space.move converges to the same order.
  const order = spaceOrder(spaces);
  useSpaceOrdering(
    client,
    cores.flatMap((core, index) => {
      const view = layouts[index]?.data;
      const target = order.get(core.coreId);
      if (!view?.value || !target) return [];
      // Spaces with unknown locations (terminal exited and folder unavailable) may just have temporarily unreadable Git state:
      // skip writeback this round to avoid wrongly promoting them to top-level; let the next read converge (SIGO-198 review J4).
      const ids = new Set(view.value.spaces.map(({ id }) => id));
      const complete = !view.pendingRepositories?.some((id) => ids.has(id));
      return [
        {
          coreId: core.coreId,
          version: view.version,
          current: view.value.spaces.map(({ id }) => id),
          order: target,
          complete,
          // Skip writeback for offline Computers and disconnected Machine targets; re-ordered once status/machine.state recovers (SIGO-195 review A6).
          reachable: coreLayoutReadable(status, core),
        },
      ];
    }),
  );
  const shown = selected
    ? spaces.find(
        ({ coreId, spaceId }) => coreId === selected.coreId && spaceId === selected.spaceId,
      )
    : undefined;
  const { name } = computer;
  const header = HEADER[status];
  const loaded = Boolean(directory) && layouts.every(({ data }) => data);
  // `hc machine` targets (SIGO-200): the same remote machine may be discovered via multiple paths, and the directory merges them by permanent ID;
  // keep listing when disconnected with connection status in the header, and layout polling catches up once reconnected.
  const machines = cores.flatMap((core) => (core.machine ? [core.machine] : []));
  const offlineMachines = machines.filter((machine) => machine.state !== "connected");
  // Online remote machines without any Spaces still need a visible entry: header `+` targets local by default since empty machines have no Space to select (review L7).
  // Only report "No Spaces yet" when that machine's layout loaded without error so an initial read failure does not offer a duplicate-creating button (review M2).
  const emptyMachines = cores.filter((core, index) => {
    const layout = layouts[index];
    return (
      core.machine?.state === "connected" &&
      Boolean(layout?.data) &&
      !layout?.isError &&
      !spaces.some((space) => space.coreId === core.coreId)
    );
  });
  // Header `+` and worktree entry share "focused terminal core -> selected Space core -> cores[0]" (SIGO-195 review A2).
  const focus = useFocusedTerminal();
  const targetCoreId = spaceTargetCore({
    directory: directory && { environmentId: directory.environmentId, cores },
    focus,
    selected: selected && { environmentId, coreId: selected.coreId },
  });
  const targetMachine = cores.find(({ coreId }) => coreId === targetCoreId)?.machine;
  const targetReachable =
    status === "online" && (!targetMachine || targetMachine.state === "connected");
  const targetCwd = useFocusedTerminalCwd(environmentId, targetCoreId ?? "");
  // Worktree entry (SIGO-199) also lists checkouts from a Space on the target core; when focused on a remote machine terminal, never use the local repo by mistake.
  const entrySpace = spaces.find(({ coreId }) => coreId === targetCoreId) ?? shown ?? spaces[0];
  const entryIndex = entrySpace
    ? cores.findIndex(({ coreId }) => coreId === entrySpace.coreId)
    : -1;
  const entryLayout = entryIndex === -1 ? undefined : layouts[entryIndex]?.data;
  const entryPending = Boolean(
    entrySpace && entryLayout?.pendingRepositories?.includes(entrySpace.spaceId),
  );
  // Creating a Space uses a layout intent (F6b): for remote Computers it goes through Web's Relay client and is verified by that Computer's Access for this Trusted device;
  // when waiting for approval, refused, or offline, that Computer will not accept it, so hide `+` in the header.
  const canCreate = computer.local || status === "online";

  /** Capture focus before opening the worktree entry; restore on Esc/cancel so focus never falls back to body (SIGO-195 review A3). */
  function openWorktrees() {
    worktreeFocus.capture();
    setWorktreeOpen(true);
  }

  function cancelWorktrees() {
    setWorktreeOpen(false);
    worktreeFocus.restore();
  }

  /** Entered an existing or new Space: focus follows the new page instead of returning to the group header button. */
  function enteredWorktrees() {
    setWorktreeOpen(false);
    worktreeFocus.forget();
  }

  /** One-step create (SIGO-197): no longer prompts for a name; uses the live cwd from timing, enters the new Space, and focuses its first terminal. */
  function addSpace(coreId: string | undefined, cwd: string | undefined) {
    if (!coreId) return;
    createSpace.create({ client, environmentId, coreId, cwd });
  }
  const cloudStatusLabel =
    computer.isCloud && computer.cloudState
      ? formatCloudEnvironmentStatusLabel(computer.cloudState, Boolean(computer.quotaExhausted))
      : undefined;
  const cloudDotStatus: "done" | "active" | "idle" =
    computer.isCloud && !computer.quotaExhausted
      ? computer.cloudState === "running"
        ? "done"
        : computer.cloudState === "waking"
          ? "active"
          : "idle"
      : "idle";
  return (
    <section
      aria-label={name}
      onPointerEnter={() => {
        if (!computer.current && status === "online") client.prewarm?.("pointer");
      }}
      onFocus={() => {
        if (!computer.current && status === "online") client.prewarm?.("focus");
      }}
      data-slot="computer-spaces"
      data-status={status}
      data-cloud={computer.isCloud ? "true" : undefined}
      data-cloud-state={
        computer.isCloud ? (computer.quotaExhausted ? "paused" : computer.cloudState) : undefined
      }
      className="flex flex-col gap-px"
    >
      {/* Sticky group header: keeps `+` within reach when scrolling a long list of Spaces. */}
      <div className="sticky top-0 z-10 flex h-5.5 flex-none items-center gap-1.5 bg-surface-ground pr-1 pl-2 text-caption font-medium text-fg-subtle">
        {computer.isCloud ? (
          <>
            <Cloud aria-hidden="true" className="size-3 flex-none text-fg-muted" />
            <StatusDot
              status={cloudDotStatus}
              variant="dot"
              title={cloudStatusLabel ?? header.label}
            />
          </>
        ) : status === "offline" || status === "refused" ? (
          <span
            aria-hidden="true"
            data-slot="status-dot"
            data-tone="idle"
            title={header.label}
            className="size-1.5 flex-none rounded-capsule border border-fg-subtle"
          />
        ) : (
          <StatusDot status={header.dot} variant="dot" title={header.label} />
        )}
        <span className="sr-only">{cloudStatusLabel ?? header.label}</span>
        <span className="min-w-0 flex-1 truncate">{name}</span>
        {cloudStatusLabel && (
          <span data-slot="cloud-env-status" className="flex-none text-caption text-fg-subtle">
            {cloudStatusLabel}
          </span>
        )}
        {isDirectoryStale(directory) && (
          <span
            role="status"
            data-slot="directory-freshness"
            data-freshness={directory?.freshness}
            className="flex-none text-caption text-fg-muted"
          >
            Syncing
          </span>
        )}
        {canCreate && (
          <button
            type="button"
            aria-label="Open or create worktree"
            title={entrySpace?.repository ? undefined : "Current Space is not in a Git repository"}
            disabled={!entrySpace || !targetReachable}
            onClick={openWorktrees}
            className="grid size-5 flex-none cursor-pointer place-items-center rounded-capsule border-0 bg-transparent text-fg-subtle hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none disabled:cursor-default disabled:opacity-40"
          >
            <GitBranch aria-hidden="true" className="size-3" />
          </button>
        )}
        {canCreate && (
          <button
            type="button"
            aria-label="New Space on this computer"
            disabled={cores.length === 0 || createSpace.isPending || !targetReachable}
            onClick={() => addSpace(targetCoreId, targetCwd)}
            className="grid size-5 flex-none cursor-pointer place-items-center rounded-capsule border-0 bg-transparent text-fg-subtle hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none disabled:cursor-default disabled:opacity-40"
          >
            <Plus aria-hidden="true" className="size-3" />
          </button>
        )}
      </div>
      {status === "approval" && (
        <p data-slot="computer-approval" className="m-0 px-2 text-body-sm text-fg-subtle">
          {computer.approvalCode
            ? `Approve this computer on that computer. Verification code ${computer.approvalCode}`
            : "Approve this computer on that computer"}
        </p>
      )}
      {status === "refused" && (
        <p data-slot="computer-refused" className="m-0 px-2 text-body-sm text-fg-subtle">
          This computer refused access or is no longer in your account.
          {!computer.local && client.target.via === "relay" && (
            <Button type="button" variant="link" size="small" onClick={() => void retry()}>
              Retry
            </Button>
          )}
        </p>
      )}
      {!directory && status === "offline" && (
        <p className="m-0 px-2 text-body-sm text-fg-subtle">
          {computer.isCloud
            ? computer.quotaExhausted
              ? "Paused; today's cloud time used up."
              : computer.cloudState === "waking"
                ? "Waking up…"
                : "Hibernated; wakes automatically when needed."
            : "Offline; Spaces not loaded yet."}
        </p>
      )}
      {offlineMachines.map((machine) => (
        <p
          key={`${machine.id}:${machine.state}`}
          data-slot="space-machine-status"
          data-target={machine.name}
          data-state={machine.state}
          className="m-0 flex items-center gap-1.5 px-2 text-body-sm text-fg-subtle"
        >
          <StatusDot status="idle" variant="dot" title={machineStatusText(machine)} />
          <span className="truncate">{machine.name}</span>
          <span className="truncate">{machineStatusText(machine)}</span>
        </p>
      ))}
      {emptyMachines.map((core) => (
        <div
          key={core.coreId}
          data-slot="space-machine-empty"
          data-target={core.machine?.name}
          className="flex h-row-dense items-center gap-1.5 px-2 text-body-sm text-fg-subtle"
        >
          <StatusDot status="done" variant="dot" title="Online" />
          <span className="min-w-0 flex-1 truncate">{core.machine?.name}</span>
          <span className="flex-none">Online · No Spaces yet</span>
          {canCreate && (
            <button
              type="button"
              aria-label={`New Space on ${core.machine?.name ?? "this remote machine"}`}
              disabled={createSpace.isPending || !coreLayoutReadable(status, core)}
              onClick={() => addSpace(core.coreId, undefined)}
              className="grid size-5 flex-none cursor-pointer place-items-center rounded-capsule border-0 bg-transparent text-fg-subtle hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none disabled:cursor-default disabled:opacity-40"
            >
              <Plus aria-hidden="true" className="size-3" />
            </button>
          )}
        </div>
      ))}
      {loaded && spaces.length === 0 && emptyMachines.length === 0 && (
        <p className="m-0 px-2 text-body-sm text-fg-subtle">No Spaces yet</p>
      )}
      {spaces.map((space) => (
        <SpaceRow
          key={`${space.coreId}/${space.spaceId}`}
          environmentId={environmentId}
          space={space}
          status={spaceStatus.get(`${space.coreId}/${space.spaceId}`)}
          offline={status === "offline" || status === "refused"}
          current={space === shown}
          canRename={canCreate && !renameSpace.isPending}
          onRename={(nextName) =>
            renameSpace.mutate({
              coreId: space.coreId,
              spaceId: space.spaceId,
              name: nextName,
            })
          }
          onOpen={() =>
            openWorkbench({
              kind: "workbench",
              environmentId,
              coreId: space.coreId,
              spaceId: space.spaceId,
            })
          }
        />
      ))}
      {worktreeOpen && entrySpace && (
        <WorktreeDialog
          computer={name}
          client={client}
          spaces={spaces}
          space={entrySpace}
          layout={entryLayout}
          pending={entryPending}
          onClose={cancelWorktrees}
          onEntered={enteredWorktrees}
        />
      )}
    </section>
  );
}

/**
 * Sidebar row for a Space. Subscribes only to its own selection (SIGO-290): driven by the window selection store during in-place local presentation switches,
 * otherwise by the Space currently shown in the URL; during full handoff preparation, highlight follows the preparing selection (ADR-0025 revision).
 */
function SpaceRow({
  environmentId,
  space,
  status,
  offline,
  current: routed,
  canRename,
  onRename,
  onOpen,
}: {
  environmentId: string;
  space: ComputerSpace;
  status: "attention" | "active" | undefined;
  offline: boolean;
  current: boolean;
  canRename: boolean;
  onRename: (name: string) => void;
  onOpen: () => void;
}) {
  const key = { environmentId, coreId: space.coreId, spaceId: space.spaceId };
  const current = useSpaceChosen(key, routed);
  const selected = useSpaceRowSelected(key, current);
  const branch = space.repository?.branch;
  const [renaming, setRenaming] = useState(false);
  const settled = useRef(false);
  const composing = useRef(false);
  // DeskShell worktree row rule: show one label only — branch when its last segment matches the name, otherwise the name; the other goes in tooltip.
  const nestedLabel =
    space.nested && branch && branch.split("/").at(-1) === space.name ? branch : space.name;
  const nestedTitle = space.nested ? branch || space.name : undefined;

  function commitRename(apply: boolean, next: string) {
    if (settled.current) return;
    settled.current = true;
    setRenaming(false);
    if (!apply) return;
    const trimmed = next.trim();
    if (trimmed !== space.name) onRename(trimmed);
  }

  function onRenameKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (composing.current || (event.key !== "Enter" && event.key !== "Escape")) return;
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (!consumeFocusKey(event.nativeEvent)) return;
    event.stopPropagation();
    commitRename(event.key === "Enter", event.currentTarget.value);
  }

  if (renaming) {
    return (
      <div
        className={`flex items-center gap-2 rounded-row ${
          space.nested ? "h-7 pr-2 pl-10" : "h-8.5 px-2"
        }`}
      >
        {space.nested ? (
          <GitBranch aria-hidden="true" className="size-3 flex-none text-fg-subtle" />
        ) : (
          <InitialTile name={space.name} />
        )}
        <input
          aria-label="Space name"
          defaultValue={space.name}
          maxLength={100}
          autoFocus
          onFocus={(event) => event.currentTarget.select()}
          onKeyDown={onRenameKeyDown}
          onCompositionStart={() => {
            composing.current = true;
          }}
          onCompositionEnd={() => {
            composing.current = false;
          }}
          onBlur={(event) => commitRename(!composing.current, event.currentTarget.value)}
          className="h-6.5 min-w-0 flex-1 rounded-capsule border border-line-well-focus bg-fill-regular px-2 text-body font-medium text-fg outline-none"
        />
      </div>
    );
  }

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <Link
          {...spaceLink(environmentId, space.coreId, space.spaceId)}
          role="button"
          aria-pressed={current}
          data-selected={selected || undefined}
          data-slot="space-row"
          data-environment-id={environmentId}
          data-core-id={space.coreId}
          data-space-id={space.spaceId}
          data-nested={space.nested ? "true" : undefined}
          title={nestedTitle}
          onKeyDown={(event) => {
            if (event.key === " " && !event.repeat) {
              event.preventDefault();
              event.currentTarget.click();
            }
          }}
          onClick={(event) => {
            if (!opensHere(event)) return;
            event.preventDefault();
            onOpen();
          }}
          className={`flex items-center rounded-row border-0 bg-transparent text-left no-underline hover:bg-fill-hover data-selected:bg-fill-selected ${
            space.nested
              ? "h-7 gap-2 pr-2 pl-10 text-body-sm text-fg-muted!"
              : `h-8.5 gap-2.5 px-2 text-body-lg ${offline ? "text-fg-subtle!" : "text-fg!"}`
          }`}
        >
          {space.nested ? (
            <GitBranch aria-hidden="true" className="size-3 flex-none text-fg-subtle" />
          ) : (
            <InitialTile
              name={space.name}
              className={offline ? "bg-fill-regular text-fg-subtle" : undefined}
            />
          )}
          {/* The name keeps its width until it alone fills the row; machine, core and branch truncate first. */}
          <span className="flex min-w-0 flex-1 items-baseline gap-2 overflow-hidden">
            <span className={space.nested ? "truncate" : "max-w-full flex-none truncate"}>
              {nestedLabel}
            </span>
            {space.nested && <span className="sr-only">Linked worktree</span>}
            {space.machine && (
              <span
                data-slot="space-machine"
                title={`hc machine ${space.machine.name}`}
                className="min-w-0 truncate text-caption text-fg-subtle"
              >
                {space.machine.name}
              </span>
            )}
            {space.core && (
              <span data-slot="space-core" className="min-w-0 truncate text-caption text-fg-subtle">
                {space.core}
              </span>
            )}
            {!space.nested && branch && (
              <span data-slot="space-branch" className="min-w-0 truncate text-label text-fg-subtle">
                {branch}
              </span>
            )}
          </span>
          {!space.nested && space.repository?.behind && (
            <span
              data-slot="space-behind"
              title="Behind remote"
              className="flex-none font-mono text-caption text-status-attention"
            >
              ↓{space.repository.behind}
            </span>
          )}
          {space.nested && status && <StatusDot status={status} variant="dot" />}
        </Link>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem
          disabled={!canRename}
          onSelect={() => {
            settled.current = false;
            setRenaming(true);
          }}
        >
          <Pencil aria-hidden="true" />
          Rename Space
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}
