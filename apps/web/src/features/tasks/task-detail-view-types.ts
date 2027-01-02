import type { TaskEvent, TaskRow } from "@sigo/tasks/contract";
import type { WorkspaceProject } from "@sigo/workspaces/contract";
import type { ReactNode } from "react";

import type { ChecklistAnswer, ChecklistStand } from "./task-checklist-answer.ts";

export interface TaskDetailDescriptionSlotProps {
  readonly task: TaskRow;
  readonly readOnly: boolean;
  readonly historyOpen: boolean;
  readonly onShowSubTasks: (ids: readonly string[]) => void;
  /** What the newest result says about the checklist. */
  readonly answer: ChecklistAnswer | undefined;
  /** An editor says where the verdicts are, because it knows a change before the Service does. */
  readonly onChecklistStand: (stand: ChecklistStand | undefined) => void;
}

export interface TaskDetailViewProps {
  readonly task: TaskRow;
  /** In the panel beside its Project, which has the notices and the list. */
  readonly embedded?: boolean;
  /** The comment that a link leads to. */
  readonly linkedCommentId?: string | undefined;
  readonly onCloseTask: () => void;
  readonly onOpenTask: (taskKey: string) => void;
  /** Goes to a Task beside this one in its list, in place of this one, so that Back leads to the list. */
  readonly onStepToTask?: ((taskKey: string) => void) | undefined;
  readonly onOpenProject?: ((project: WorkspaceProject) => void) | undefined;
  /** Optional deterministic clock override for tests and Gallery fixtures. */
  readonly now?: number | undefined;
  /** Optional static Activity events override for tests and Gallery fixtures. */
  readonly eventsOverride?: readonly TaskEvent[] | undefined;
  /** Optional layout override for narrow-width tests and Gallery fixtures. */
  readonly forceNarrow?: boolean | undefined;
  /** Optional initial More actions menu open state for Gallery fixtures. */
  readonly initialMenuOpen?: boolean | undefined;
  /** SIGO-655 seam: swap in collaborative Tiptap 3 + Yjs description editor. */
  readonly renderDescription?: ((props: TaskDetailDescriptionSlotProps) => ReactNode) | undefined;
  /** Earlier versions occupies the right column or overlays a narrow page. */
  readonly renderHistoryPanel?:
    | ((props: {
        readonly task: TaskRow;
        readonly isNarrow: boolean;
        readonly onClose: () => void;
      }) => ReactNode)
    | undefined;
  /** Show the list again over a narrow preview. */
  readonly onShowHistory?: (() => void) | undefined;
  readonly onHistoryOpenChange?: ((open: boolean) => void) | undefined;
}
