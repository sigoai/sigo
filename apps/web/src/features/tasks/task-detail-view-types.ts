import type { TaskEvent, TaskRow } from "@sigo/tasks/contract";
import type { WorkspaceProject } from "@sigo/workspaces/contract";
import type { ReactNode } from "react";

export interface TaskDetailDescriptionSlotProps {
  readonly task: TaskRow;
  readonly readOnly: boolean;
  readonly historyOpen: boolean;
  readonly onCloseHistory: () => void;
  readonly onShowSubTasks: (ids: readonly string[]) => void;
}

export interface TaskDetailViewProps {
  readonly task: TaskRow;
  /** The comment that a link leads to. */
  readonly linkedCommentId?: string | undefined;
  readonly onCloseTask: () => void;
  readonly onOpenTask: (taskKey: string) => void;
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
  /** SIGO-655 seam: Description history panel toggled from More actions (right column on wide, stacked on narrow). */
  readonly renderHistoryPanel?:
    | ((props: {
        readonly task: TaskRow;
        readonly isNarrow: boolean;
        readonly onClose: () => void;
      }) => ReactNode)
    | undefined;
  /** Optional callback fired when Description history opens or closes. */
  readonly onHistoryOpenChange?: ((open: boolean) => void) | undefined;
}
