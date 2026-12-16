import { mergeTaskLabelOptimistically, undoTaskLabelMergeOptimistically } from "@sigo/tasks/client";
import {
  areTaskLabelNamesSimilar,
  compareTaskLabels,
  type TaskLabelGroupRow,
  type TaskLabelRow,
} from "@sigo/tasks/contract";
import type { WorkspaceSyncSession } from "@sigo/workspaces/client";
import { WorkspaceSyncMutationRejectedError } from "@sigo/workspaces/headless";
import { Ellipsis } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";

import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Popover,
  PopoverContent,
} from "../../ui/index.ts";
import { PopoverAnchor } from "../../ui/popover.tsx";
import { TaskLabelPicker, type TaskToastNotice } from "../tasks/index.ts";

type MergeState =
  | {
      readonly kind: "merge";
      readonly source: TaskLabelRow;
      readonly target: TaskLabelRow;
      readonly operationId: string;
      readonly taskCount?: number;
    }
  | { readonly kind: "failure"; readonly message: string; readonly detail: string };

export function useWorkspaceLabelMerge(
  session: WorkspaceSyncSession,
  counts: ReadonlyMap<string, number>,
) {
  const [state, setState] = useState<MergeState | null>(null);

  function merge(source: TaskLabelRow, target: TaskLabelRow) {
    const { mutationId, confirmed } = mergeTaskLabelOptimistically(session, {
      sourceId: source.id,
      targetId: target.id,
    });
    setState({ kind: "merge", source, target, operationId: mutationId });
    void confirmed.then(
      (result) =>
        setState((current) =>
          current?.kind === "merge" && current.operationId === mutationId
            ? { ...current, ...result }
            : current,
        ),
      (error: unknown) =>
        setState((current) =>
          current?.kind === "merge" && current.operationId === mutationId
            ? {
                kind: "failure",
                message: "Could not merge labels",
                detail: rejectionMessage(error),
              }
            : current,
        ),
    );
  }

  const undo =
    state?.kind === "merge"
      ? () => {
          setState(null);
          void undoTaskLabelMergeOptimistically(
            session,
            { sourceId: state.source.id, operationId: state.operationId },
            state.target.id,
          ).catch((error: unknown) => {
            setState(
              (current) =>
                current ?? {
                  kind: "failure",
                  message: "Could not undo",
                  detail: rejectionMessage(error),
                },
            );
          });
        }
      : undefined;

  const taskCount =
    state?.kind === "merge" ? (state.taskCount ?? counts.get(state.target.id) ?? 0) : 0;
  const notice: TaskToastNotice | null =
    state?.kind === "merge"
      ? {
          id: 0,
          kind: "undo",
          message: state.source.name + " merged into " + state.target.name,
          detail: `${taskCount} ${taskCount === 1 ? "Task now shows" : "Tasks now show"} ${state.target.name}.`,
          undoable: true,
        }
      : state
        ? {
            id: 0,
            kind: "info",
            message: state.message,
            detail: state.detail,
            undoable: false,
          }
        : null;
  return { merge, undo, notice, dismiss: () => setState(null) };
}

function rejectionMessage(error: unknown): string {
  return error instanceof WorkspaceSyncMutationRejectedError
    ? error.rejection.reason
    : "Nothing was changed.";
}

export function WorkspaceLabelActions({
  label,
  activeLabels,
  groups,
  menuItems,
  lifecycleItems,
  taskCount,
  onRename,
  onColor,
  onMerge,
}: {
  readonly label: TaskLabelRow;
  readonly activeLabels: readonly TaskLabelRow[];
  readonly groups: ReadonlyMap<string, TaskLabelGroupRow>;
  readonly menuItems: ReactNode;
  readonly lifecycleItems: ReactNode;
  readonly taskCount: number;
  readonly onRename: () => void;
  readonly onColor: () => void;
  readonly onMerge: (target: TaskLabelRow) => void;
}) {
  const [mergeOpen, setMergeOpen] = useState(false);
  const openMergeAfterMenu = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const candidates = mergeOpen ? activeLabels.filter(({ id }) => id !== label.id) : [];
  return (
    <Popover open={mergeOpen} onOpenChange={setMergeOpen}>
      <DropdownMenu>
        <PopoverAnchor asChild>
          <DropdownMenuTrigger asChild>
            <Button
              ref={trigger}
              type="button"
              variant="ghost"
              size="small"
              iconOnly
              aria-label={`Actions for ${label.name}`}
              className="size-6"
            >
              <Ellipsis aria-hidden="true" className="size-4" />
            </Button>
          </DropdownMenuTrigger>
        </PopoverAnchor>
        <DropdownMenuContent
          align="end"
          onCloseAutoFocus={(event) => {
            if (!openMergeAfterMenu.current) return;
            event.preventDefault();
            openMergeAfterMenu.current = false;
            setMergeOpen(true);
          }}
        >
          <DropdownMenuItem onSelect={onRename}>Rename</DropdownMenuItem>
          <DropdownMenuItem onSelect={onColor}>Change color</DropdownMenuItem>
          {menuItems}
          <DropdownMenuItem
            disabled={activeLabels.length < 2}
            onSelect={() => {
              openMergeAfterMenu.current = true;
            }}
          >
            Merge into…
          </DropdownMenuItem>
          {lifecycleItems}
        </DropdownMenuContent>
      </DropdownMenu>
      <PopoverContent
        variant="bare"
        aria-label={`Merge ${label.name} into`}
        side="top"
        align="end"
        sideOffset={6}
        className="task-label-picker-panel max-w-[calc(100dvw-2rem)]"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          input.current?.focus();
        }}
        onCloseAutoFocus={(event) => {
          if (trigger.current?.isConnected) {
            event.preventDefault();
            trigger.current.focus();
          }
        }}
      >
        {mergeOpen && (
          <TaskLabelPicker
            labels={candidates}
            groups={groups}
            assigned={[]}
            mergePreview={{ name: label.name, taskCount }}
            getSuggestions={() =>
              candidates
                .filter((candidate) => areTaskLabelNamesSimilar(label.name, candidate.name))
                .sort(compareTaskLabels)
                .map(({ id }) => id)
            }
            inputRef={input}
            onToggle={(id) => {
              const target = candidates.find((candidate) => candidate.id === id);
              if (target) onMerge(target);
            }}
            onEscape={() => setMergeOpen(false)}
          />
        )}
      </PopoverContent>
    </Popover>
  );
}
