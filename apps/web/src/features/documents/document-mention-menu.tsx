import { useWorkspaceDocuments } from "@sigo/documents/headless";
import type { ExplainerMention } from "@sigo/explainers/contract";
import type { TaskStatusRow } from "@sigo/tasks/contract";
import { useWorkspaceTasks, useWorkspaceTaskStatuses } from "@sigo/tasks/headless";
import {
  projectsCollectionDescriptor,
  useWorkspaceSyncCollection,
} from "@sigo/workspaces/headless";
import { useRouter } from "@tanstack/react-router";
import type { Editor } from "@tiptap/core";
import { FileText } from "lucide-react";
import { useEffect, useRef, useState, type RefObject } from "react";

import { cn } from "../../ui/index.ts";
import { ExplainerThumbnail, type ExplainerAccess } from "../explainers/explainer-discovery.tsx";
import { useExplainerMentions } from "../explainers/use-explainer-mentions.ts";
import {
  useOptionalWorkspaceTasksSession,
  type WorkspaceTasksContextValue,
} from "../tasks/index.ts";
import { measureSlashMenuPosition } from "../tasks/task-collab-description-helpers.ts";
import { TaskStatusGlyph } from "../tasks/task-glyphs.tsx";
import { DocumentIcon } from "./document-icons.tsx";
import {
  MENTION_PICKER_GROUPS,
  applyMentionItem,
  buildMentionPickerItems,
  findActiveMentionCommand,
  type ActiveMentionCommand,
  type MentionPickerGroup,
  type MentionPickerItem,
} from "./document-mention-model.ts";
import { ExplainerMentionShare } from "./explainer-mention-share.tsx";

export {
  MENTION_PICKER_GROUPS,
  applyMentionItem,
  buildMentionPickerItems,
  findActiveMentionCommand,
  type ActiveMentionCommand,
  type MentionPickerGroup,
  type MentionPickerItem,
};

// Shared `@` mention picker matching DeskWorkspaceDocuments (`mention` state; Decision 0077, ADR-0069).
// Works across Documents, Task descriptions, and Project briefs via `WorkspaceMentionPickerBridge`.

export interface DocumentMentionMenuProps {
  readonly items: readonly MentionPickerItem[];
  readonly explainerAccess?: ExplainerAccess;
  readonly workspaceId?: string;
  readonly selectedIndex: number;
  readonly onSelectIndex: (index: number) => void;
  readonly onSelectItem: (item: MentionPickerItem) => void;
  readonly position?: { readonly top: number; readonly left: number } | undefined;
  readonly statuses?: readonly TaskStatusRow[] | undefined;
}

export function DocumentMentionMenu({
  items,
  selectedIndex,
  onSelectIndex,
  onSelectItem,
  position,
  statuses,
  explainerAccess,
  workspaceId,
}: DocumentMentionMenuProps) {
  if (items.length === 0) return null;

  const clampedIndex = Math.min(Math.max(0, selectedIndex), items.length - 1);
  const indexByKey = new Map<string, number>();
  items.forEach((item, index) => indexByKey.set(item.key, index));

  return (
    <div
      role="listbox"
      aria-label="Mention"
      data-slot="document-mention-menu"
      style={position ? { top: position.top, left: position.left } : undefined}
      className={cn(
        "thin-scroll sigo-doc-mention-menu absolute z-20 overflow-y-auto rounded-card bg-surface-popover p-1.5 text-body text-fg-on-popover shadow-overlay ring-1 ring-line-overlay",
        items.some(({ kind }) => kind === "explainer") ? "w-100" : "w-85",
      )}
    >
      {MENTION_PICKER_GROUPS.map((group) => {
        const groupItems = items.filter((item) => item.group === group);
        if (groupItems.length === 0) return null;
        return (
          <div key={group} role="group" aria-label={group}>
            <div className="px-2 pt-1.5 pb-0.5 text-caption font-semibold text-fg-subtle">
              {group}
            </div>
            {groupItems.map((item) => {
              const index = indexByKey.get(item.key) ?? 0;
              const selected = index === clampedIndex;
              return (
                <button
                  key={item.key}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  data-mention-option-kind={item.kind}
                  data-mention-option-id={item.targetId}
                  onMouseEnter={() => onSelectIndex(index)}
                  onMouseDown={(event) => {
                    event.preventDefault();
                    onSelectItem(item);
                  }}
                  className={cn(
                    "flex w-full cursor-pointer items-center gap-2.5 rounded-inner border-0 px-2 text-left text-body text-fg-on-popover outline-none",
                    item.kind === "explainer" ? "h-13.5" : "h-7.5",
                    selected ? "bg-fill-selected" : "bg-transparent hover:bg-fill-hover",
                  )}
                >
                  {item.kind === "member" ? (
                    <span
                      aria-hidden="true"
                      className="grid size-4.5 flex-none place-items-center rounded-capsule bg-fill-strong text-caption font-semibold text-fg"
                    >
                      {item.avatarLetter}
                    </span>
                  ) : item.kind === "task" ? (
                    <TaskStatusGlyph status={item.taskStatus} statuses={statuses} />
                  ) : item.kind === "explainer" ? (
                    item.explainer && explainerAccess ? (
                      <ExplainerThumbnail
                        item={item.explainer}
                        access={explainerAccess}
                        compact
                        workspaceId={item.explainer.entryId ? workspaceId : undefined}
                      />
                    ) : (
                      <FileText aria-hidden="true" className="size-3.5 flex-none text-fg-muted" />
                    )
                  ) : item.kind === "project" ? (
                    <svg
                      width="14"
                      height="14"
                      viewBox="0 0 16 16"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                      className="flex-none text-fg-muted"
                    >
                      <path d="M2.5 3.5h4l1.5 1.5h5.5v7.5h-11z" />
                    </svg>
                  ) : (
                    <DocumentIcon
                      icon={item.documentIcon}
                      className="size-3.5 flex-none text-fg-muted"
                    />
                  )}
                  <span className="min-w-0 flex-1 truncate">
                    {item.label}
                    {item.kind === "explainer" && (
                      <span className="block text-label text-fg-subtle">{item.meta}</span>
                    )}
                  </span>
                  {item.kind !== "explainer" && item.meta.length > 0 && (
                    <span className="flex-none text-label text-fg-subtle">{item.meta}</span>
                  )}
                </button>
              );
            })}
          </div>
        );
      })}
    </div>
  );
}

interface ActiveMentionState {
  readonly command: ActiveMentionCommand;
  readonly items: readonly MentionPickerItem[];
  readonly selectedIndex: number;
}

export interface EditorMentionHandle {
  readonly sync: (editor: Editor) => void;
  readonly handleKeyDown: (event: KeyboardEvent, editor: Editor | null) => boolean;
  readonly clear: () => void;
}

export interface WorkspaceMentionPickerBridgeProps {
  readonly editor: Editor | null;
  readonly containerRef: RefObject<HTMLDivElement | null>;
  readonly readOnly: boolean;
  readonly includeExplainers?: boolean;
  readonly currentDocumentId?: string | undefined;
  readonly handleRef: RefObject<EditorMentionHandle | null>;
}

/**
 * Reusable `@` mention picker bridge shared by Documents, Task descriptions, and Project briefs.
 * Renders nothing outside `WorkspaceTasksSyncProvider` (for standalone unit tests).
 */
export function WorkspaceMentionPickerBridge(props: WorkspaceMentionPickerBridgeProps) {
  const ctx = useOptionalWorkspaceTasksSession();
  const router = useRouter({ warn: false });
  const [command, setCommand] = useState<ActiveMentionCommand | null>(null);
  if (!ctx) return null;
  const picker = { ...props, ctx, command, setCommand };
  return props.includeExplainers && router ? (
    <RoutedWorkspaceMentionPicker {...picker} />
  ) : (
    <ActiveWorkspaceMentionPicker {...picker} />
  );
}

interface ActiveWorkspaceMentionPickerProps extends WorkspaceMentionPickerBridgeProps {
  readonly ctx: WorkspaceTasksContextValue;
  readonly command: ActiveMentionCommand | null;
  readonly setCommand: (command: ActiveMentionCommand | null) => void;
  readonly explainerAccess?: ExplainerAccess | undefined;
  readonly explainers?: readonly ExplainerMention[] | undefined;
}

function RoutedWorkspaceMentionPicker(props: ActiveWorkspaceMentionPickerProps) {
  const { ctx, command, readOnly } = props;
  const { access, items } = useExplainerMentions(
    ctx.session,
    ctx.workspace.id,
    undefined,
    Boolean(command && !readOnly && !ctx.isOffline),
  );
  return (
    <ActiveWorkspaceMentionPicker
      {...props}
      explainerAccess={access}
      explainers={access.accountId && access.accountId === ctx.currentAccountId ? items : undefined}
    />
  );
}

function ActiveWorkspaceMentionPicker({
  ctx,
  editor,
  containerRef,
  readOnly,
  currentDocumentId,
  handleRef,
  command,
  setCommand,
  explainerAccess,
  explainers,
}: ActiveWorkspaceMentionPickerProps) {
  const docsQuery = useWorkspaceDocuments(ctx.session);
  const tasksQuery = useWorkspaceTasks(ctx.session);
  const statusesQuery = useWorkspaceTaskStatuses(ctx.session);
  const projectsQuery = useWorkspaceSyncCollection(ctx.session, projectsCollectionDescriptor);

  const mentionStateRef = useRef<ActiveMentionState | null>(null);
  const dismissedFromRef = useRef<number | null>(null);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [offerId, setOfferId] = useState<string | null>(null);
  const [position, setPosition] = useState<{ readonly top: number; readonly left: number }>({
    top: 32,
    left: 0,
  });
  const sources = {
    members: ctx.members,
    tasks: tasksQuery.items,
    statuses: statusesQuery.items,
    documents: docsQuery.items,
    projects: projectsQuery.items,
    explainers,
  };
  const sourcesRef = useRef(sources);
  useEffect(() => {
    sourcesRef.current = sources;
  });

  function clear() {
    mentionStateRef.current = null;
    dismissedFromRef.current = null;
    setCommand(null);
    setSelectedIndex(0);
    setOfferId(null);
  }

  function selectItem(
    targetEditor: Editor,
    activeCommand: ActiveMentionCommand,
    item: MentionPickerItem,
  ) {
    clear();
    applyMentionItem(targetEditor, activeCommand, item);
    if (item.explainer?.canShare && ctx.canMutate && !ctx.isOffline) {
      setOfferId(item.targetId);
    }
  }

  function sync(targetEditor: Editor) {
    if (readOnly) {
      clear();
      return;
    }
    const found = findActiveMentionCommand(targetEditor);
    if (!found) {
      dismissedFromRef.current = null;
      mentionStateRef.current = null;
      setCommand(null);
      return;
    }
    if (dismissedFromRef.current === found.from) {
      mentionStateRef.current = null;
      setCommand(null);
      return;
    }
    const items = buildMentionPickerItems({
      query: found.query,
      ...sourcesRef.current,
      currentDocumentId,
    });
    setOfferId(null);
    const nextIndex =
      mentionStateRef.current?.command.from === found.from
        ? Math.max(0, Math.min(mentionStateRef.current.selectedIndex, items.length - 1))
        : 0;
    mentionStateRef.current = { command: found, items, selectedIndex: nextIndex };
    setCommand(found);
    setSelectedIndex(nextIndex);
    setPosition(measureSlashMenuPosition(targetEditor, containerRef.current, found.from));
  }

  function handleKeyDown(event: KeyboardEvent, targetEditor: Editor | null): boolean {
    if (event.isComposing || targetEditor?.view.composing || readOnly) return false;
    if (offerId && event.key === "Escape") {
      event.preventDefault();
      setOfferId(null);
      return true;
    }
    const active = mentionStateRef.current;
    if (!active) return false;
    const { command: activeCommand } = active;
    const items = buildMentionPickerItems({
      query: activeCommand.query,
      ...sourcesRef.current,
      currentDocumentId,
    });
    if (items.length === 0 && event.key !== "Escape") return false;
    const currentIndex = Math.min(active.selectedIndex, items.length - 1);
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const delta = event.key === "ArrowDown" ? 1 : -1;
      const next = (currentIndex + delta + items.length) % items.length;
      mentionStateRef.current = { ...active, selectedIndex: next };
      setSelectedIndex(next);
      return true;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      const chosen = items[currentIndex];
      if (chosen && targetEditor) selectItem(targetEditor, activeCommand, chosen);
      return true;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      dismissedFromRef.current = activeCommand.from;
      mentionStateRef.current = null;
      setCommand(null);
      return true;
    }
    return false;
  }

  useEffect(() => {
    handleRef.current = { sync, handleKeyDown, clear };
    return () => {
      handleRef.current = null;
    };
  });

  const activeCommand = readOnly ? null : command;
  const activeItems = activeCommand
    ? buildMentionPickerItems({
        query: activeCommand.query,
        ...sources,
        currentDocumentId,
      })
    : [];

  if (offerId && !readOnly)
    return (
      <ExplainerMentionShare
        key={offerId}
        id={offerId}
        ctx={ctx}
        position={position}
        dismiss={() => {
          setOfferId(null);
          editor?.commands.focus();
        }}
      />
    );
  if (!activeCommand || activeItems.length === 0) return null;

  return (
    <DocumentMentionMenu
      items={activeItems}
      {...(explainerAccess && { explainerAccess })}
      workspaceId={ctx.workspace.id}
      selectedIndex={Math.min(selectedIndex, activeItems.length - 1)}
      position={position}
      statuses={statusesQuery.items}
      onSelectIndex={(index) => {
        setSelectedIndex(index);
        if (mentionStateRef.current) {
          mentionStateRef.current = { ...mentionStateRef.current, selectedIndex: index };
        }
      }}
      onSelectItem={(item) => {
        if (editor) selectItem(editor, activeCommand, item);
      }}
    />
  );
}
