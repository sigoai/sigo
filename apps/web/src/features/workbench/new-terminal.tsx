import { layoutIds } from "@sigo/layout/contract";
import { queryKeys } from "@sigo/state/react";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import { HTTPError } from "ky";
import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from "react";

import {
  Alert,
  AlertDescription,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  Input,
  Kbd,
  Label,
  SegmentedToggleGroup,
  SegmentedToggleGroupItem,
} from "../../ui/index.ts";
import { computerClient, environmentKey } from "../environment/environment-api.ts";
import { computerSpaces } from "./computer-spaces.ts";
import { keepCloseFocus } from "./focus-return.ts";
import {
  layoutQuery,
  LayoutWriteOutcomeUnknown,
  LayoutWriteUnsent,
  useLayout,
} from "./layout-api.ts";
import {
  canSplit,
  createTerminalIntent,
  defaultTarget,
  isRunPresetId,
  parseWorktreeDraft,
  presetOf,
  reconcileTerminalCreation,
  RUN_PRESETS,
  shouldAcceptCreateReceipt,
  terminalTargets,
  type CurrentPlace,
  type FocusedPane,
  type PendingTerminalCreation,
  type PlacementChoice,
  type RunPresetId,
  type DialogComputer,
  type TerminalTarget,
  type WorktreeDraft,
  createFailure,
} from "./new-terminal.ts";
import { NewWorktreeFields } from "./new-worktree-fields.tsx";
import { canRunShortcut, isComposingKey } from "./shortcuts.ts";
import { isApple } from "./shortcuts.ts";
import { TargetPicker } from "./terminal-target-picker.tsx";
import { useWorkbench } from "./workbench-context.ts";

// New terminal dialog (DeskNewTerminal board, ADR-0008): choose target (computer / Space / worktree),
// program, task name, and placement; Cmd+Enter creates. Opened via tab bar `+`, Cmd+T, or Cmd+K
// "New terminal", with split direction selectable in the form.
// "or New worktree" asks the Environment to create a worktree first (G5b) and opens the terminal in it.
// When signed in on desktop, targets can include other online computers on the Account (F6b): the
// create-terminal intent is sent via Web's Relay client and checked by that computer's Access for
// Trusted device authorization; each Web page opens one computer.

const LAST_RUN_KEY = "sigo:new-terminal:last-run";

function readLastRun(): RunPresetId | undefined {
  try {
    const stored = localStorage.getItem(LAST_RUN_KEY);
    return isRunPresetId(stored) ? stored : undefined;
  } catch {
    // Storage may be unavailable in private browsing or restricted contexts; fall back to default preset.
    return undefined;
  }
}

function saveLastRun(id: RunPresetId | undefined) {
  try {
    if (id) localStorage.setItem(LAST_RUN_KEY, id);
  } catch {
    // Failing to persist the last-used preset only affects the default selection.
  }
}

/** Cmd+Enter (Ctrl+Enter on Windows / Linux) submits; ignores Enter during IME composition. */
function submitOnModEnter(event: KeyboardEvent<HTMLFormElement>) {
  if (
    event.key !== "Enter" ||
    !(event.metaKey || event.ctrlKey) ||
    !canRunShortcut(event.nativeEvent)
  )
    return;
  event.preventDefault();
  event.currentTarget.requestSubmit();
}

export interface CreatedTerminal {
  environmentId: string;
  coreId: string;
  spaceId: string;
  tabId: string | undefined;
  paneId: string;
}

export function NewTerminalDialog({
  computers,
  current,
  focused,
  initialPlacement,
  onCreated,
  onClose,
}: {
  /** Selectable computers, with the main-stage computer first. */
  computers: readonly DialogComputer[];
  /** Space and focused pane terminal's cwd on open: defaults target to the matching worktree. */
  current: CurrentPlace | undefined;
  /** Focused pane in the current tab; target for splits. */
  focused: FocusedPane | undefined;
  initialPlacement: PlacementChoice;
  onCreated: (created: CreatedTerminal) => void;
  onClose: () => void;
}) {
  const ids = { command: useId(), name: useId(), where: useId() };
  const workbench = useWorkbench();
  const places = computers.flatMap((computer) =>
    computer.cores.map(({ coreId }) => ({ environmentId: computer.environmentId, coreId })),
  );
  const layouts = useQueries({
    queries: places.map(({ environmentId, coreId }) =>
      layoutQuery(computerClient(workbench, environmentId), coreId),
    ),
  });
  // Layout queries are flattened by computer then core; slice back into each computer's cores.
  const targets: TerminalTarget[] = [];
  for (let index = 0, offset = 0; index < computers.length; index++) {
    const computer = computers[index];
    if (!computer) continue;
    const views = layouts.slice(offset, offset + computer.cores.length).map(({ data }) => data);
    offset += computer.cores.length;
    targets.push(...terminalTargets(computer, computerSpaces(computer.cores, views)));
  }
  const [chosen, choose] = useState<string>();
  const target = targets.find(({ key }) => key === chosen) ?? defaultTarget(targets, current);
  const [command, setCommand] = useState<string>(() => {
    const last = readLastRun();
    return RUN_PRESETS.find(({ id }) => id === (last ?? "claude"))?.command ?? "";
  });
  const [lastRun] = useState(readLastRun);
  const [placement, setPlacement] = useState<PlacementChoice>(initialPlacement);
  const splittable = canSplit(target, focused);
  const where: PlacementChoice = splittable ? placement : "tab";
  // One ID per dialog open: retries of the same attempt will not create a second terminal (Environment
  // deduplicates by ID); reset to a new ID only when the user manually retries after confirming not created.
  const [id, setId] = useState(() => crypto.randomUUID());
  const queryClient = useQueryClient();
  const layoutComputer = target?.environmentId ?? computers[0]?.environmentId;
  const activeComputerClient = layoutComputer
    ? computerClient(workbench, layoutComputer)
    : undefined;
  const {
    layout,
    edit,
    refresh: refreshLayout,
  } = useLayout(activeComputerClient, target?.coreId ?? "");
  const checked = presetOf(command);
  const [worktreeDraft, setWorktreeDraft] = useState<WorktreeDraft>();
  // New worktree does not apply when switching to a Space without a repository (home directory).
  const drafting = target?.worktree ? worktreeDraft : undefined;
  const [draftProblem, setDraftProblem] = useState("");
  const [rejection, setRejection] = useState<string>();
  const [pendingUnknown, setPendingUnknown] = useState<PendingTerminalCreation>();
  const [manualRecheckDone, setManualRecheckDone] = useState(false);

  const requestSeqRef = useRef(0);
  const activeGenerationRef = useRef<number | undefined>(undefined);
  const hasPendingUnknownRef = useRef(false);

  const pendingComputer = pendingUnknown
    ? computers.find(({ environmentId }) => environmentId === pendingUnknown.environmentId)
    : target
      ? computers.find(({ environmentId }) => environmentId === target.environmentId)
      : computers[0];
  const activeCoreStatus = pendingComputer?.coreStatus;
  const activeGeneration = activeCoreStatus?.generation;
  const hasPendingUnknown = pendingUnknown !== undefined;

  useEffect(() => {
    activeGenerationRef.current = activeGeneration;
    hasPendingUnknownRef.current = hasPendingUnknown;
  }, [activeGeneration, hasPendingUnknown]);

  const pendingDirectoryCore = pendingUnknown
    ? pendingComputer?.cores.find(({ coreId }) => coreId === pendingUnknown.coreId)
    : undefined;
  const pendingSyncedAt = activeCoreStatus?.lastSyncedAt ?? undefined;
  const syncedByStatus =
    pendingUnknown !== undefined &&
    activeCoreStatus !== undefined &&
    activeCoreStatus.state === "connected" &&
    activeCoreStatus.freshness === "fresh" &&
    ((pendingUnknown.startedGeneration !== undefined &&
      activeCoreStatus.generation > pendingUnknown.startedGeneration) ||
      (pendingSyncedAt !== undefined &&
        pendingUnknown.baselineSyncedAt !== undefined &&
        pendingSyncedAt > pendingUnknown.baselineSyncedAt));

  // After entering outcome-unknown state, trigger one directory and layout verification query (never resend creation).
  useEffect(() => {
    if (!pendingUnknown || !activeComputerClient) return;
    let cancelled = false;
    const targetClient = activeComputerClient;
    const identity = environmentKey(targetClient.target);
    refreshLayout();
    void queryClient
      .invalidateQueries({ queryKey: queryKeys.environment(identity, "terminals") })
      .then(async () => {
        if (cancelled) return;
        // Trigger an explicit directory refresh query to handle single RPC timeouts when the control link stayed up.
        if (targetClient.target.via === "local") {
          await targetClient.api
            .post("/api/terminals", { json: { refresh: true } })
            .json()
            .catch(() => undefined);
        }
        if (!cancelled) {
          refreshLayout();
          setManualRecheckDone(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [pendingUnknown, activeComputerClient, queryClient, refreshLayout]);

  const reconciliation = pendingUnknown
    ? reconcileTerminalCreation(pendingUnknown, {
        directoryCore: pendingDirectoryCore,
        layout: layout.data,
        coreStatus: activeCoreStatus,
        directorySyncedAfterUnknown: syncedByStatus || manualRecheckDone,
      })
    : undefined;

  function submit(event?: FormEvent<HTMLFormElement>) {
    event?.preventDefault();
    if (!target || !layout.data || edit.isPending) return;
    // Block duplicate submit while outcome-unknown reconciliation is checking or already confirmed the terminal exists.
    if (
      pendingUnknown &&
      reconciliation &&
      (reconciliation.status === "checking" ||
        reconciliation.status === "found_in_layout" ||
        reconciliation.status === "found_in_directory")
    )
      return;
    let newWorktree;
    if (drafting) {
      const parsed = parseWorktreeDraft(drafting);
      if ("problem" in parsed) return setDraftProblem(parsed.problem);
      newWorktree = parsed.newWorktree;
    }
    setDraftProblem("");
    setRejection(undefined);
    const nextId =
      pendingUnknown && reconciliation?.status === "not_found" ? crypto.randomUUID() : id;
    if (nextId !== id) setId(nextId);
    setPendingUnknown(undefined);
    setManualRecheckDone(false);

    const name = event ? new FormData(event.currentTarget).get("name") : undefined;
    const taskName = typeof name === "string" ? name.trim() : "";
    const intent = createTerminalIntent({
      id: nextId,
      target,
      placement: where,
      focused,
      command,
      name: taskName,
      newWorktree,
    });
    if (!intent) return;

    const requestSeq = ++requestSeqRef.current;
    const targetComputer = computers.find(
      ({ environmentId }) => environmentId === target.environmentId,
    );
    const startedGeneration = targetComputer?.coreStatus?.generation;
    const baselineSyncedAt = targetComputer?.coreStatus?.lastSyncedAt ?? undefined;
    const targetCore = targetComputer?.cores.find(({ coreId }) => coreId === target.coreId);
    const knownAddresses = (targetCore?.terminals ?? []).map(({ address }) => address);
    const { tabId, paneId } = layoutIds(intent);
    const pendingCandidate: PendingTerminalCreation = {
      requestSeq,
      startedGeneration,
      baselineSyncedAt,
      knownAddresses,
      environmentId: target.environmentId,
      coreId: target.coreId,
      spaceId: target.spaceId,
      tabId: intent.placement.kind === "tab" ? tabId : focused?.tabId,
      paneId,
      name: taskName || undefined,
      layoutVersion: layout.data.version,
    };

    saveLastRun(checked);
    edit.mutate(
      { version: layout.data.version, intent },
      {
        onSuccess: ({ obsolete }) => {
          if (
            !shouldAcceptCreateReceipt(
              requestSeqRef.current,
              requestSeq,
              activeGenerationRef.current,
              startedGeneration,
              hasPendingUnknownRef.current,
            )
          ) {
            return;
          }
          if (obsolete) return;
          onCreated({
            environmentId: target.environmentId,
            coreId: target.coreId,
            spaceId: target.spaceId,
            tabId: pendingCandidate.tabId,
            paneId,
          });
        },
        onError: async (error) => {
          if (requestSeq !== requestSeqRef.current || hasPendingUnknownRef.current) return;
          // Reconnect may advance generation before the 504 outcome_unknown receipt arrives; as long as this is still the active request, enter directory reconciliation.
          if (error instanceof LayoutWriteOutcomeUnknown) {
            setManualRecheckDone(false);
            setPendingUnknown(pendingCandidate);
            return;
          }
          if (
            !shouldAcceptCreateReceipt(
              requestSeqRef.current,
              requestSeq,
              activeGenerationRef.current,
              startedGeneration,
              hasPendingUnknownRef.current,
            )
          ) {
            return;
          }
          if (error instanceof LayoutWriteUnsent) {
            setRejection("Create request was not sent. Check your connection and try again.");
            return;
          }
          if (!(error instanceof HTTPError)) return;
          const body: unknown = await error.response
            .clone()
            .json()
            .catch(() => undefined);
          const code = typeof body === "object" && body && "error" in body ? body.error : undefined;
          setRejection(createFailure(code));
        },
      },
    );
  }

  let problem = "";
  let outcomeBanner:
    | {
        readonly tone: "default" | "destructive";
        readonly text: string;
        readonly openCreated?: CreatedTerminal;
      }
    | undefined;
  if (pendingUnknown && reconciliation) {
    if (reconciliation.status === "checking") {
      outcomeBanner = {
        tone: "default",
        text: "Creation outcome unknown. Checking the shared directory; do not create again.",
      };
    } else if (reconciliation.status === "found_in_layout") {
      outcomeBanner = {
        tone: "default",
        text: "Confirmed in the shared directory and layout that the terminal was created.",
        openCreated: {
          environmentId: pendingUnknown.environmentId,
          coreId: pendingUnknown.coreId,
          spaceId: pendingUnknown.spaceId,
          tabId: reconciliation.tabId ?? pendingUnknown.tabId,
          paneId: reconciliation.paneId,
        },
      };
    } else if (reconciliation.status === "found_in_directory") {
      outcomeBanner = {
        tone: "default",
        text: `Found the new terminal (${reconciliation.address}) in the shared directory. Do not create again.`,
      };
    } else {
      outcomeBanner = {
        tone: "destructive",
        text: "Checked the shared directory after reconnecting and did not find a new terminal. You can submit again.",
      };
    }
  } else if (!targets.length && layouts.every(({ data }) => data))
    problem = "No Spaces on this computer yet. Create one from the sidebar first.";
  else if (draftProblem) problem = draftProblem;
  else if (layout.isError) problem = "Could not read this Space's layout. Try again later.";
  else if (edit.error) problem = rejection ?? "Could not create terminal. Please try again.";
  else if (edit.data?.obsolete)
    problem = "The pane to split is no longer there. Choose another placement.";

  const submitBlockedByUnknown =
    pendingUnknown !== undefined &&
    reconciliation !== undefined &&
    reconciliation.status !== "not_found";

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        size="lg"
        anchor="top"
        className="gap-0 overflow-hidden p-0 text-body sm:top-37.5"
        // Focus is managed by the opener: returns to the opener on cancel, or moves to the new pane's terminal on creation.
        onCloseAutoFocus={keepCloseFocus}
        onEscapeKeyDown={(event) => {
          if (isComposingKey(event)) event.preventDefault();
        }}
      >
        <div className="flex items-center justify-between pt-4.5 pr-4 pb-1 pl-5.5">
          <DialogTitle className="text-title font-semibold">New terminal</DialogTitle>
        </div>
        <DialogDescription className="sr-only">
          Start a new terminal in the selected computer&apos;s core and place it in the layout.
        </DialogDescription>
        {/* styles.css applies a narrow column grid to global form elements (outside the Tailwind layer); override inline to restore full width. */}
        <form
          style={{ display: "block", maxWidth: "none", margin: 0 }}
          onSubmit={submit}
          onKeyDown={submitOnModEnter}
        >
          <div className="flex flex-col gap-4.5 px-5.5 pt-3 pb-5">
            <div className="flex flex-col gap-1.5">
              <span id={ids.where} className="text-label font-medium text-fg-muted">
                Where
              </span>
              <TargetPicker
                labelledBy={ids.where}
                computer={target?.computer ?? computers[0]?.name ?? "This computer"}
                targets={targets}
                target={target}
                onChoose={choose}
              />
              <NewWorktreeFields
                target={target}
                draft={drafting}
                onDraft={(draft) => {
                  setWorktreeDraft(draft);
                  setDraftProblem("");
                }}
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <span className="text-label font-medium text-fg-muted">Program</span>
              <div role="radiogroup" aria-label="Program" className="grid grid-cols-4 gap-1.5">
                {RUN_PRESETS.map((preset) => {
                  const sub =
                    preset.id === "shell"
                      ? "Login shell"
                      : preset.id === lastRun
                        ? "Last used"
                        : "";
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      role="radio"
                      aria-checked={checked === preset.id}
                      onClick={() => setCommand(preset.command)}
                      className="flex h-13 min-w-0 cursor-pointer flex-col items-start justify-center gap-0.5 rounded-card border-0 bg-fill-regular px-3 text-left text-fg transition-colors hover:bg-fill-strong focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none aria-checked:bg-fill-selected aria-checked:ring-2 aria-checked:ring-accent"
                    >
                      <span className="max-w-full truncate font-medium">{preset.label}</span>
                      {sub && <span className="text-caption text-fg-subtle">{sub}</span>}
                    </button>
                  );
                })}
              </div>
              <Label htmlFor={ids.command} className="sr-only">
                Command
              </Label>
              <Input
                id={ids.command}
                value={command}
                placeholder="Start a login shell, or enter a command to run"
                maxLength={1000}
                spellCheck={false}
                autoComplete="off"
                className="h-8.5 border-0 px-3.5 font-mono text-label focus-within:ring-2 focus-within:ring-line-focus"
                onChange={(event) => setCommand(event.currentTarget.value)}
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor={ids.name} className="text-label font-medium text-fg-muted">
                Task name{" "}
                <span className="font-normal text-fg-subtle">
                  optional; the agent updates it itself
                </span>
              </Label>
              <Input
                id={ids.name}
                name="name"
                maxLength={100}
                placeholder="e.g. SIGO-23 implementation"
                autoComplete="off"
                className="h-8.5 border-0 px-3.5 text-body focus-within:ring-2 focus-within:ring-line-focus"
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <span className="text-label font-medium text-fg-muted">Place</span>
              <SegmentedToggleGroup
                type="single"
                segmentSize="sm"
                aria-label="Placement"
                className="h-8.5 w-full"
                value={where}
                onValueChange={(value) => {
                  if (value === "tab" || value === "right" || value === "down") setPlacement(value);
                }}
              >
                <SegmentedToggleGroupItem value="tab" className="h-full flex-1 text-body">
                  New tab
                </SegmentedToggleGroupItem>
                <SegmentedToggleGroupItem
                  value="right"
                  className="h-full flex-1 text-body"
                  disabled={!splittable}
                >
                  Split right
                </SegmentedToggleGroupItem>
                <SegmentedToggleGroupItem
                  value="down"
                  className="h-full flex-1 text-body"
                  disabled={!splittable}
                >
                  Split below
                </SegmentedToggleGroupItem>
              </SegmentedToggleGroup>
            </div>

            {outcomeBanner && (
              <Alert
                variant={outcomeBanner.tone}
                data-slot="create-outcome-banner"
                data-outcome={reconciliation?.status ?? "unknown"}
              >
                <AlertDescription>{outcomeBanner.text}</AlertDescription>
              </Alert>
            )}
            {problem && (
              <Alert variant="destructive">
                <AlertDescription>{problem}</AlertDescription>
              </Alert>
            )}
          </div>

          <div className="flex items-center gap-2 px-5.5 pt-3.5 pb-4.5">
            <span className="flex-1 text-body-sm text-fg-subtle">
              Terminals run in the core and keep running when the window is closed
            </span>
            <Button
              type="button"
              variant="secondary"
              className="px-4 text-body font-medium"
              onClick={onClose}
            >
              {reconciliation?.status === "found_in_directory" ? "Close" : "Cancel"}
            </Button>
            {outcomeBanner?.openCreated ? (
              <Button
                type="button"
                variant="accent"
                className="px-4 text-body font-semibold"
                onClick={() => onCreated(outcomeBanner.openCreated!)}
              >
                Open new terminal
              </Button>
            ) : (
              <Button
                type="submit"
                variant="accent"
                className="gap-2 px-4 text-body font-semibold"
                disabled={!target || !layout.data || edit.isPending || submitBlockedByUnknown}
                loading={edit.isPending || reconciliation?.status === "checking"}
              >
                {reconciliation?.status === "not_found" ? "Create again" : "Create"}
                <Kbd variant="plain">{isApple ? "⌘↵" : "Ctrl+↵"}</Kbd>
              </Button>
            )}
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
