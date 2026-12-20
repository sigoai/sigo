import { formatCloudEnvironmentStatusLabel } from "@sigo/cloud-environments/headless";
import { queryKeys } from "@sigo/state/react";
import type { InboxEntry } from "@sigo/terminals/contract";
import { useMutation, useQueries, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { useState } from "react";

import { Button, StatusDot, toast } from "../../ui/index.ts";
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
import { useFocusReturn } from "./focus-return.ts";
import { useFocusedTerminal, useFocusedTerminalCwd } from "./focused-terminal.ts";
import { editLayout, layoutQuery, mergeLayoutView, type LayoutView } from "./layout-api.ts";
import { layoutReadable } from "./layout-status.ts";
import { ComputerSpacesHeader } from "./sidebar-computer-header.tsx";
import { computerStatusNote, type ComputerRowFilter } from "./sidebar-computer-menu.tsx";
import { SpaceRow } from "./sidebar-space-row.tsx";
import { useSpaceOrdering } from "./space-order.ts";
import { spaceTargetCore } from "./space-target.ts";
import { tabStatus } from "./tab-status.ts";
import { useOpenScene } from "./use-open-scene.ts";
import { useComputerClient } from "./workbench-context.ts";
import { WorktreeDialog } from "./worktree-entry.tsx";

// Computer group in the sidebar Spaces section (DeskShell board, decision 0157): a collapsible computer parent row with the worktree entry and `+`; below, one level in, is the merged list of Spaces across cores on this Computer.
// After signing in to an Account, one group per Computer (SIGO-112): when remote goes offline, the header says so ("Offline 12 min") while already-loaded Spaces remain listed.
// SIGO-198: only list real Spaces from the shared layout; linked worktree Spaces indent under the repository's first main checkout Space.

type Selection = { coreId: string; spaceId: string };

/** Whether a core on this Computer should keep layout push and polling active: skip offline Computers and disconnected Machine targets. */
function coreLayoutReadable(
  status: ComputerStatus,
  core: { machine?: { state: string } | undefined },
) {
  return layoutReadable(status, core.machine);
}

const EMPTY_INBOX: readonly InboxEntry[] = [];

export function ComputerSpaces({
  computer,
  inboxEntries = EMPTY_INBOX,
  selected,
  open,
  filter,
  onToggle,
}: {
  computer: Computer;
  /** The computer row is expanded; collapsed computers list no Spaces (state kept by the sidebar). */
  open: boolean;
  /** The sidebar's Spaces filter, for the computer row menu; absent while it doesn't apply. */
  filter?: ComputerRowFilter | undefined;
  onToggle: () => void;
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
  // Space the worktree dialog lists checkouts for; `startNew` opens straight to the new-worktree fields.
  const [worktree, setWorktree] = useState<{
    coreId: string;
    spaceId: string;
    startNew: boolean;
  }>();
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
  // Read live, so the dialog follows layout updates while it is open.
  const worktreeSpace =
    worktree &&
    spaces.find(
      ({ coreId, spaceId }) => coreId === worktree.coreId && spaceId === worktree.spaceId,
    );
  const worktreeLayout = worktreeSpace
    ? layouts[cores.findIndex(({ coreId }) => coreId === worktreeSpace.coreId)]?.data
    : undefined;
  // Creating a Space uses a layout intent (F6b): for remote Computers it goes through Web's Relay client and is verified by that Computer's Access for this Trusted device;
  // when waiting for approval, refused, or offline, that Computer will not accept it, so hide `+` in the header.
  const canCreate = computer.local || status === "online";
  const renameNote = canCreate
    ? renameSpace.isPending
      ? "Renaming…"
      : undefined
    : computerStatusNote(status);

  /** Capture focus before opening the worktree entry; restore on Esc/cancel so focus never falls back to body (SIGO-195 review A3). */
  function openWorktrees(space: ComputerSpace | undefined, startNew = false) {
    if (!space) return;
    worktreeFocus.capture();
    setWorktree({ coreId: space.coreId, spaceId: space.spaceId, startNew });
  }

  function cancelWorktrees() {
    setWorktree(undefined);
    worktreeFocus.restore();
  }

  /** Entered an existing or new Space: focus follows the new page instead of returning to the group header button. */
  function enteredWorktrees() {
    setWorktree(undefined);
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
      className="flex flex-col gap-0.5"
    >
      <ComputerSpacesHeader
        computer={computer}
        status={status}
        cloudStatusLabel={cloudStatusLabel}
        cloudDotStatus={cloudDotStatus}
        entrySpace={entrySpace}
        targetReachable={targetReachable}
        createPending={createSpace.isPending}
        coresReady={cores.length > 0}
        open={open}
        filter={filter}
        onToggle={onToggle}
        onOpenWorktrees={() => openWorktrees(entrySpace)}
        onAddSpace={() => addSpace(targetCoreId, targetCwd)}
      />
      {open && (
        <>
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
          {spaces.map((space, index) => (
            <SpaceRow
              key={`${space.coreId}/${space.spaceId}`}
              environmentId={environmentId}
              local={client.target.via === "local"}
              space={space}
              // Linked worktrees follow their main checkout, so the guide runs on while the next row is nested too.
              moreNested={spaces[index + 1]?.nested === true}
              status={spaceStatus.get(`${space.coreId}/${space.spaceId}`)}
              offline={status === "offline" || status === "refused"}
              current={space === shown}
              menu={{
                renameNote,
                worktreeNote: !space.repository
                  ? "Not a Git repository"
                  : coreLayoutReadable(status, space)
                    ? undefined
                    : "Offline",
                // Linked worktrees follow their main checkout Space in this list.
                parentName: spaces.slice(0, index).findLast(({ nested }) => !nested)?.name,
                onWorktrees: (startNew) => openWorktrees(space, startNew),
              }}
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
        </>
      )}
      {worktree && worktreeSpace && (
        <WorktreeDialog
          computer={name}
          client={client}
          spaces={spaces}
          space={worktreeSpace}
          startNew={worktree.startNew}
          layout={worktreeLayout}
          pending={Boolean(worktreeLayout?.pendingRepositories?.includes(worktreeSpace.spaceId))}
          onClose={cancelWorktrees}
          onEntered={enteredWorktrees}
        />
      )}
    </section>
  );
}
