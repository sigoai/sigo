import type { CollabMentionKind } from "@sigo/collab/schema";
import type { WorkspaceDocumentListItem } from "@sigo/documents/contract";
import type { ExplainerMention } from "@sigo/explainers/contract";
import { resolveTaskStatus, type TaskRow, type TaskStatusRow } from "@sigo/tasks/contract";
import {
  PROJECT_STATUS_LABELS,
  type WorkspaceMember,
  type WorkspaceProject,
} from "@sigo/workspaces/contract";
import type { Editor } from "@tiptap/core";

import { displayDocumentTitle } from "./document-tree-model.ts";

// Pure trigger detection, grouping, filtering, and insertion helpers for the `@` mention picker
// (Decision 0077, ADR-0069, SIGO-799).

export type MentionPickerGroup = "People" | "Tasks" | "Documents" | "Projects" | "Explainers";

export const MENTION_PICKER_GROUPS: readonly MentionPickerGroup[] = [
  "People",
  "Explainers",
  "Tasks",
  "Documents",
  "Projects",
];

export interface ActiveMentionCommand {
  readonly from: number;
  readonly to: number;
  readonly query: string;
}

export interface MentionPickerItem {
  readonly key: string;
  readonly group: MentionPickerGroup;
  readonly kind: CollabMentionKind;
  readonly targetId: string;
  readonly label: string;
  readonly insertLabel: string;
  readonly meta: string;
  readonly explainer?: ExplainerMention;
  readonly avatarLetter?: string | undefined;
  readonly taskStatus?: TaskStatusRow | undefined;
  readonly documentIcon?: string | null | undefined;
}

const MENTION_TRIGGER_RE = /(?:^|[\s([{])@([^\s@\0][^@\0\n]{0,47})?$/;
const MAX_ITEMS_PER_GROUP_DEFAULT = 5;
const MAX_ITEMS_PER_GROUP_FILTERED = 8;

function capitalizeRole(role: string): string {
  if (!role) return "";
  return `${role.slice(0, 1).toUpperCase()}${role.slice(1)}`;
}

/**
 * Returns the active `@<query>` mention range when typing `@` at the start of a block or after
 * whitespace/opening punctuation (outside code blocks and inline code).
 */
export function findActiveMentionCommand(editor: Editor): ActiveMentionCommand | null {
  const { selection } = editor.state;
  if (!selection.empty) return null;
  const { $from } = selection;
  if ($from.parent.type.name === "codeBlock") return null;
  if ($from.marks().some((mark) => mark.type.name === "code")) return null;

  const beforeText = $from.parent.textBetween(0, $from.parentOffset, "\0", "\0");
  const match = MENTION_TRIGGER_RE.exec(beforeText);
  if (!match) return null;

  const query = match[1] ?? "";
  const atIndex = beforeText.lastIndexOf("@");
  if (atIndex < 0) return null;
  const from = $from.start() + atIndex;
  const to = selection.from;
  if (from < 0 || to <= from) return null;
  return { from, to, query };
}

/** Builds grouped, filtered mention picker items across People, Tasks, Documents, and Projects. */
export function buildMentionPickerItems(input: {
  readonly query: string;
  readonly members: readonly WorkspaceMember[];
  readonly tasks: readonly TaskRow[];
  readonly statuses: readonly TaskStatusRow[];
  readonly documents: readonly WorkspaceDocumentListItem[];
  readonly projects: readonly WorkspaceProject[];
  readonly explainers?: readonly ExplainerMention[] | undefined;
  readonly currentDocumentId?: string | undefined;
}): readonly MentionPickerItem[] {
  const needle = input.query.trim().toLowerCase();
  const limit = needle ? MAX_ITEMS_PER_GROUP_FILTERED : MAX_ITEMS_PER_GROUP_DEFAULT;
  const matches = (...parts: readonly string[]) =>
    !needle || parts.some((part) => part.toLowerCase().includes(needle));

  const statusById = new Map<string, TaskStatusRow>();
  for (const status of input.statuses) statusById.set(status.id, status);

  const activeDocs = input.documents.filter((doc) => doc.deletedAt === null);
  const docById = new Map<string, WorkspaceDocumentListItem>();
  for (const doc of activeDocs) docById.set(doc.id, doc);

  const items: MentionPickerItem[] = [];

  // 1. People
  let count = 0;
  for (const member of input.members) {
    if (count >= limit) break;
    const email = member.email ?? "";
    const name = member.name.trim() || email || "Member";
    const roleLabel = capitalizeRole(member.role);
    if (!matches(name, email, roleLabel)) continue;
    items.push({
      key: `member:${member.accountId}`,
      group: "People",
      kind: "member",
      targetId: member.accountId,
      label: name,
      insertLabel: name,
      meta: roleLabel,
      avatarLetter: name.slice(0, 1).toLocaleUpperCase(),
    });
    count += 1;
  }

  count = 0;
  for (const explainer of input.explainers ?? []) {
    if (count >= limit) break;
    if (!matches(explainer.title, explainer.authorName, explainer.audience)) continue;
    items.push({
      key: `explainer:${explainer.id}`,
      group: "Explainers",
      kind: "explainer",
      targetId: explainer.id,
      label: explainer.title,
      insertLabel: "",
      meta: explainer.audience,
      explainer,
    });
    count += 1;
  }

  // 2. Tasks
  count = 0;
  for (const task of input.tasks) {
    if (count >= limit) break;
    const status = resolveTaskStatus(task.statusId, statusById);
    const identifier = task.identifier ?? "";
    const fullLabel = identifier ? `${identifier} ${task.title}` : task.title;
    const meta = status?.name ?? "";
    if (!matches(fullLabel, identifier, task.title, meta)) continue;
    items.push({
      key: `task:${task.id}`,
      group: "Tasks",
      kind: "task",
      targetId: task.id,
      label: fullLabel,
      insertLabel: fullLabel,
      meta,
      taskStatus: status,
    });
    count += 1;
  }

  // 3. Documents
  count = 0;
  for (const doc of activeDocs) {
    if (count >= limit) break;
    if (input.currentDocumentId && doc.id === input.currentDocumentId) continue;
    const title = displayDocumentTitle(doc.title);
    const parent = doc.parentId ? docById.get(doc.parentId) : undefined;
    const meta = parent ? displayDocumentTitle(parent.title) : "";
    if (!matches(title, meta)) continue;
    items.push({
      key: `document:${doc.id}`,
      group: "Documents",
      kind: "document",
      targetId: doc.id,
      label: title,
      insertLabel: title,
      meta,
      documentIcon: doc.icon,
    });
    count += 1;
  }

  // 4. Projects
  count = 0;
  for (const project of input.projects) {
    if (count >= limit) break;
    if (project.deletedAt !== null) continue;
    const meta = PROJECT_STATUS_LABELS[project.status];
    if (!matches(project.name, project.summary, meta)) continue;
    items.push({
      key: `project:${project.id}`,
      group: "Projects",
      kind: "project",
      targetId: project.id,
      label: project.name,
      insertLabel: project.name,
      meta,
    });
    count += 1;
  }

  return items;
}

/** Replaces the `@<query>` trigger with an atomic `mentionChip` followed by a trailing space. */
export function applyMentionItem(
  editor: Editor,
  command: ActiveMentionCommand,
  item: MentionPickerItem,
): void {
  editor
    .chain()
    .focus()
    .deleteRange({ from: command.from, to: command.to })
    .insertContent([
      {
        type: "mentionChip",
        attrs: {
          kind: item.kind,
          targetId: item.targetId,
          label: item.kind === "explainer" ? "" : item.insertLabel,
        },
      },
      { type: "text", text: " " },
    ])
    .run();
}
