import type { DiscussionThread } from "@sigo/comments/client";
import { type CommentRow, type CommentReaction } from "@sigo/comments/contract";
import { DEFAULT_TASK_STATUSES, type TaskEvent, type TaskRow } from "@sigo/tasks/contract";
import { useState } from "react";

import { CommentFilesContext } from "../../features/comments/comment-files.ts";
import { CommentReferencesContext } from "../../features/comments/comment-references.ts";
import type { CommentUpload } from "../../features/comments/comment-uploads.ts";
import { TaskActivityView } from "../../features/tasks/task-activity-view.tsx";
import type { TaskCommentDrafts } from "../../features/tasks/task-comment-drafts.ts";
import type { PointedComment } from "../../features/tasks/task-comment-thread.tsx";
import { TaskFollowButton } from "../../features/tasks/task-follow-button.tsx";
import type { TaskCommentActionsFor } from "../../features/tasks/use-task-comment-actions.ts";
import type { TaskCommentEditing } from "../../features/tasks/use-task-comment-editing.ts";
import type { GalleryGroup } from "../entry.ts";
import { GalleryState } from "../gallery-frame.tsx";
import { WithOpenTool, Written } from "../task-activity-hands.tsx";
import { CUSTOMER_SEES, FILES, draftsOf } from "./task-activity-files.ts";
import { BOARD_MEMBERS } from "./task-activity-members.ts";

// The Activity of a Task (TaskActivity board, decision 0215), at the 680px of the board and with its words.

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const NOW = Date.UTC(2027, 0, 25, 12);
const ME = "zio-314";
const ROSTER = new Map(["Mei", "Leen", ME].map((name) => [name, name]));

function noop() {}

const FOLLOWERS: ReadonlySet<string> = new Set(ROSTER.keys());

const TASK: TaskRow = {
  id: "41",
  number: 41,
  identifier: "PAY-41",
  title: "Fix Safari pay click",
  statusId: "status_in_review",
  priority: "high",
  assignee: { kind: "member", accountId: ME },
  dueDate: null,
  descriptionMarkdown: "",
  descriptionSource: "client",
  projectId: null,
  outcomeId: null,
  parentTaskId: null,
  subTaskOrderKey: null,
  manualOrderKey: "aV",
  labelIds: [],
  createdBy: "Mei",
  createdAt: NOW - 37 * DAY,
  updatedAt: NOW,
  deletedAt: null,
  deletedBy: null,
};

const CREATED: TaskEvent = {
  id: "created",
  taskId: TASK.id,
  kind: "created",
  actorAccountId: "Mei",
  actorName: "Mei",
  fromValue: null,
  toValue: null,
  note: null,
  createdAt: TASK.createdAt,
};

function said(author: string, body: string, ago: number, via: string | null = null): CommentRow {
  return {
    id: `${author}-${ago}`,
    subject: { kind: "task", id: TASK.id },
    threadId: "",
    body,
    authorId: author,
    authorName: author,
    via,
    createdAt: NOW - ago,
    editedAt: null,
    deletedAt: null,
  };
}

function thread(comments: CommentRow[], unsentIds: readonly string[] = []): DiscussionThread {
  return {
    id: comments[0]?.id ?? "",
    subject: { kind: "task", id: TASK.id },
    resolution: null,
    comments,
    unsentIds,
    reactions: [],
  };
}

function talk(unsentIds: readonly string[] = []): DiscussionThread[] {
  return [
    thread([
      said("Mei", "Only Safari 17 is affected. Keep Chrome and Firefox unchanged.", 2 * DAY),
      said("Leen", "Confirmed on 17.2 as well. 17.1 is fine.", DAY),
    ]),
    thread(
      [
        said(
          "Leen",
          "The WebKit trace shows why: the click is lost while the address form closes. `pointerup` arrives every time.",
          40 * MINUTE,
          "Codex",
        ),
        said(
          ME,
          "Good. I will ship it with the refund flow in [PAY-39](sigo://task/39).",
          12 * MINUTE,
        ),
      ],
      unsentIds,
    ),
  ];
}

/** The first comment is gone and keeps its place, and the reader's own reply just went. */
function talkWithDeletions(): DiscussionThread[] {
  const [first, second] = talk();
  if (!first || !second) return [];
  const [opening, ...replies] = first.comments;
  if (!opening) return [];
  return [
    { ...first, comments: [{ ...opening, body: null, deletedAt: NOW }, ...replies] },
    { ...second, comments: second.comments.slice(0, 1) },
  ];
}

function agreed(accountId: string, commentId: string): CommentReaction {
  return {
    id: `${accountId}:${commentId}`,
    subject: { kind: "task", id: TASK.id },
    commentId,
    emoji: "👍",
    accountId,
    accountName: accountId,
    createdAt: NOW - DAY,
  };
}

/** With a reaction and an edited reply. */
function talkWithEdit(): DiscussionThread[] {
  const [first, second] = talk();
  const [opening, reply] = second?.comments ?? [];
  if (!first || !second || !opening || !reply) return [];
  return [
    { ...first, reactions: [agreed("Leen", first.id), agreed(ME, first.id)] },
    { ...second, comments: [opening, { ...reply, editedAt: NOW - 5 * MINUTE }] },
  ];
}

const REPLY_ID = `${ME}-${12 * MINUTE}`;
const TALK = talk();
const LONG = [
  ...TALK.slice(0, 1),
  thread([
    said(
      "Noor",
      "I went through the reports of November by hand. What they have in common:\n\n- The address form is open when the button is pressed\n- The card was saved before, or belongs to a company\n- The keyboard of the iPad is on the screen\n- Waiting for two seconds and pressing again helps\n- Private windows make no difference\n- It happens with and without a content blocker\n- Nobody saw it on an iPhone\n- One report is from a Mac with a trackpad",
      DAY,
    ),
  ]),
];
const EDITED = talkWithEdit();
const DELETED = talkWithDeletions();
/** The menu of a reply on the board. */
const ACTIONS: TaskCommentActionsFor = () => [
  [
    { label: "Edit", onSelect: noop },
    { label: "Copy link", onSelect: noop },
    { label: "Copy text", onSelect: noop },
  ],
  [{ label: "Resolve with this reply", onSelect: noop }],
  [{ label: "Delete", onSelect: noop }],
];

function editingOf(id?: string): TaskCommentEditing {
  return {
    stateOf: (comment) => (comment === id ? "asked" : undefined),
    open: noop,
    close: noop,
    save: noop,
  };
}
const SETTLED = { resolvedBy: "Leen", resolvedByName: "Leen", resolvedAt: NOW - DAY };
/** Mei's thread, settled: with `answer` as its conclusion, or without one. */
function settled(replies: CommentRow[], answer: CommentRow | null): DiscussionThread[] {
  const mei = TALK[0]?.comments[0];
  const open = thread([...(mei ? [mei] : []), ...replies]);
  const resolution = { ...SETTLED, conclusionId: answer?.id ?? null };
  return [{ ...open, resolution }, ...TALK.slice(1)];
}
const CONFIRMED = said("Leen", "Confirmed on 17.2 as well. 17.1 is fine.", DAY + 2 * HOUR);
const ASKED = said("Mei", "Do we leave 17.1 as it is?", DAY + HOUR);
const ANSWER = said("Leen", "Safari 17.0 and 17.2 fail, 17.1 works. We fix all of 17.", DAY);
const RESOLVED = settled([CONFIRMED, ASKED, ANSWER], null);
const CONCLUDED = settled([CONFIRMED, ASKED, ANSWER], ANSWER);
const WAITING = talk([REPLY_ID]);

const UPLOADING: CommentUpload = {
  id: 1,
  target: `task:${TASK.id}`,
  name: "voiceover.mov",
  percent: 64,
  failed: false,
};
const NOTHING_WRITTEN: TaskCommentDrafts = {};

const ATTACHED: readonly DiscussionThread[] = [
  ...TALK.slice(0, 1),
  thread([said("Mei", CUSTOMER_SEES, 40 * MINUTE)]),
];
const REFUSED: TaskCommentDrafts = {
  [`task:${TASK.id}`]: {
    id: "refused",
    taskId: TASK.id,
    text: "I will test it on an iPad this afternoon.",
    returned: {
      mutationIds: [],
      length: 0,
      problem: "Not posted. Sigo could not save it. Your text is still here.",
    },
  },
};

function Activity({
  threads = TALK,
  offline = false,
  pointed,
  written = NOTHING_WRITTEN,
  uploading,
  editingId,
}: {
  readonly uploading?: readonly CommentUpload[];
  readonly pointed?: PointedComment;
  readonly threads?: readonly DiscussionThread[];
  readonly offline?: boolean;
  readonly written?: TaskCommentDrafts;
  readonly editingId?: string;
}) {
  const [drafts] = useState(() => draftsOf(written, uploading ?? []));
  return (
    <div className="w-170">
      <CommentFilesContext value={FILES}>
        <TaskActivityView
          task={TASK}
          history={{ events: [CREATED], retry: noop }}
          threads={threads}
          statuses={DEFAULT_TASK_STATUSES}
          reader={{
            accountId: ME,
            roster: ROSTER,
            isOffline: offline,
            canPost: true,
            drafts,
            now: NOW,
            actionsFor: ACTIONS,
            onReact: noop,
            editing: editingOf(editingId),
          }}
          loading={false}
          settled
          pointed={pointed}
          complete
          follow={
            <TaskFollowButton
              followers={FOLLOWERS}
              accountId={ME}
              roster={ROSTER}
              onChange={noop}
            />
          }
          onPost={noop}
        />
      </CommentFilesContext>
    </div>
  );
}

export const taskActivityEntries = {
  "task-activity": {
    covers: [],
    render: () => (
      <>
        <GalleryState title="A discussion" code="state=open">
          <Activity threads={EDITED} />
        </GalleryState>
        <GalleryState title="Nothing was said" code="state=empty">
          <Activity threads={[]} />
        </GalleryState>
        <GalleryState title="A reply that waits for the connection" code="state=offline">
          <Activity threads={WAITING} offline />
        </GalleryState>
      </>
    ),
  },
  "task-activity-linked": {
    covers: [],
    render: () => (
      <GalleryState title="Opened from a link to one comment" code="state=linked">
        <Activity pointed={{ id: `Leen-${DAY}`, lit: true, whole: true }} />
      </GalleryState>
    ),
  },
  "task-activity-long": {
    covers: [],
    render: () => (
      <GalleryState title="A comment that is cut, by someone who left" code="state=long">
        <Activity threads={LONG} />
      </GalleryState>
    ),
  },
  "task-activity-resolved": {
    covers: [],
    render: () => (
      <>
        <GalleryState title="A resolved thread is one line" code="state=resolved">
          <Activity threads={RESOLVED} />
        </GalleryState>
        <GalleryState title="A thread with a conclusion" code="state=conclusion">
          <Activity threads={CONCLUDED} />
        </GalleryState>
      </>
    ),
  },
  "task-activity-writing": {
    covers: [],
    render: () => (
      <GalleryState title="A comment being written" code="state=writing">
        <Written
          text={
            "VoiceOver reads the label but not the price yet. Two things to check:\n\n- iPhone, with the address form open\n- iPad, with a keyboard"
          }
        >
          <Activity uploading={[UPLOADING]} />
        </Written>
      </GalleryState>
    ),
  },
  "task-activity-attachments": {
    covers: [],
    render: () => (
      <GalleryState title="An image and a file" code="state=attachments">
        <Activity threads={ATTACHED} />
      </GalleryState>
    ),
  },
  "task-activity-refused": {
    covers: [],
    render: () => (
      <GalleryState title="A refused comment, back in its field" code="state=refused">
        <Activity written={REFUSED} />
      </GalleryState>
    ),
  },
  "task-activity-replying": {
    covers: [],
    render: () => (
      <GalleryState title="A reply being written" code="state=replying">
        <Written reply text="I can test it on an iPad this afternoon.">
          <Activity />
        </Written>
      </GalleryState>
    ),
  },
  "task-activity-mentioning": {
    covers: [],
    render: () => (
      <GalleryState title="Choosing a person with @" code="state=mentioning">
        <CommentReferencesContext value={BOARD_MEMBERS}>
          <Written reply text="Can you @">
            <Activity />
          </Written>
        </CommentReferencesContext>
      </GalleryState>
    ),
  },
  "task-activity-menu": {
    covers: [],
    render: () => (
      <GalleryState title="The menu of one's own reply" code="state=menu">
        <WithOpenTool commentId={REPLY_ID} tool="more">
          <Activity />
        </WithOpenTool>
      </GalleryState>
    ),
  },
  "task-activity-reacting": {
    covers: [],
    render: () => (
      <GalleryState title="Choosing an emoji" code="state=reacting">
        <WithOpenTool commentId={REPLY_ID} tool="react">
          <Activity />
        </WithOpenTool>
      </GalleryState>
    ),
  },
  "task-activity-editing": {
    covers: [],
    render: () => (
      <GalleryState title="A reply being edited" code="state=editing">
        <Activity editingId={REPLY_ID} />
      </GalleryState>
    ),
  },
  "task-activity-deleted": {
    covers: [],
    render: () => (
      <GalleryState title="Deleted comments" code="state=deleted">
        <Activity threads={DELETED} />
      </GalleryState>
    ),
  },
} satisfies GalleryGroup;
