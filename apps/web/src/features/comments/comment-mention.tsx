import { mentionDisplayText, type CollabMentionKind } from "@sigo/collab/schema";
import { Link } from "@tanstack/react-router";
import { NodeViewWrapper, type NodeViewProps } from "@tiptap/react";

import {
  taskStatusOf,
  useCommentReferences,
  useReferencedTask,
  type CommentPerson,
  type CommentTasks,
} from "./comment-references.ts";

// A person or a Task in the text of a comment (TaskActivity board). The key of a Task says which one it is,
// and pointing at it says its title and status, all as they are now.

interface MentionProps {
  readonly targetId: string;
  /** What it was called when it was written. */
  readonly label: string;
}

const CHIP = "sigo-comment-mention";

function PersonMention({
  people,
  targetId,
  label,
}: MentionProps & { readonly people: readonly CommentPerson[] }) {
  const person = people.find(({ id }) => id === targetId);
  const hasLeft = people.length > 0 && !person;
  return (
    <span
      className={CHIP}
      data-gone={hasLeft || undefined}
      title={hasLeft ? "Former member" : undefined}
    >
      {mentionDisplayText("member", person?.name ?? label)}
    </span>
  );
}

function TaskMention({
  tasks,
  targetId,
  label,
  isLink,
}: MentionProps & { readonly tasks: CommentTasks; readonly isLink: boolean }) {
  const task = useReferencedTask(tasks, targetId);
  if (!task)
    return (
      <span className={CHIP} data-gone title="This Task was deleted">
        <s>{mentionDisplayText("task", label)}</s> Deleted
      </span>
    );
  const name = task.identifier ?? task.title;
  const status = taskStatusOf(tasks, task)?.name;
  const about = status ? `${task.title} (${status})` : task.title;
  if (!isLink || !task.identifier)
    return (
      <span className={CHIP} title={about}>
        {name}
      </span>
    );
  return (
    <Link
      {...tasks.linkTo(task.identifier)}
      className={CHIP}
      title={about}
      aria-label={`${name} ${about}`}
    >
      {name}
    </Link>
  );
}

export function CommentMention({
  kind,
  targetId,
  label,
  isLink = true,
}: MentionProps & {
  readonly kind: CollabMentionKind;
  /** False in a field, where a press places the caret. */
  readonly isLink?: boolean;
}) {
  const references = useCommentReferences();
  if (references && kind === "member")
    return <PersonMention people={references.people} targetId={targetId} label={label} />;
  if (references?.tasks && kind === "task")
    return (
      <TaskMention tasks={references.tasks} targetId={targetId} label={label} isLink={isLink} />
    );
  return <span className={CHIP}>{mentionDisplayText(kind, label)}</span>;
}

/** The same in the field, where a mention is one letter for the caret. */
export function CommentMentionNodeView({ node }: NodeViewProps) {
  const { kind, targetId, label } = node.attrs as MentionProps & { kind: CollabMentionKind };
  return (
    <NodeViewWrapper as="span" contentEditable={false}>
      <CommentMention kind={kind} targetId={targetId} label={label} isLink={false} />
    </NodeViewWrapper>
  );
}
