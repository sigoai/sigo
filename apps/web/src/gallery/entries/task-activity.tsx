import { createStore } from "@sigo/state";
import type { TaskDiscussionThread } from "@sigo/tasks/client";
import {
  DEFAULT_TASK_STATUSES,
  type TaskComment,
  type TaskEvent,
  type TaskRow,
} from "@sigo/tasks/contract";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { TaskActivityView } from "../../features/tasks/task-activity-view.tsx";
import type {
  TaskCommentDraftStore,
  TaskCommentDrafts,
} from "../../features/tasks/task-comment-drafts.ts";
import type { PointedComment } from "../../features/tasks/task-comment-thread.tsx";
import type { TaskCommentActionsFor } from "../../features/tasks/use-task-comment-actions.ts";
import type { GalleryGroup } from "../entry.ts";
import { GalleryState } from "../gallery-frame.tsx";

// The Activity of a Task (TaskActivity board, decision 0215), at the 680px of the board and with its words.

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const NOW = Date.UTC(2027, 0, 25, 12);
const ME = "zio-314";
const ROSTER = new Map(["Mei", "Leen", ME].map((name) => [name, name]));

function noop() {}

const TASK: TaskRow = {
  id: "41",
  number: 41,
  identifier: "PAY-41",
  title: "Fix Safari pay click",
  statusId: "status_in_review",
  priority: "high",
  ownerId: ME,
  dueDate: null,
  descriptionMarkdown: "",
  descriptionSource: "client",
  projectId: null,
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

function said(author: string, body: string, ago: number, via: string | null = null): TaskComment {
  return {
    id: `${author}-${ago}`,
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

function thread(comments: TaskComment[], unsentIds: readonly string[] = []): TaskDiscussionThread {
  return { id: comments[0]?.id ?? "", taskId: TASK.id, resolution: null, comments, unsentIds };
}

function talk(unsentIds: readonly string[] = []): TaskDiscussionThread[] {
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
const ACTIONS: TaskCommentActionsFor = () => [[{ label: "Copy text", onSelect: noop }]];
const SETTLED = { resolvedBy: "Leen", resolvedByName: "Leen", resolvedAt: NOW - DAY };
/** Mei's thread, settled: with `answer` as its conclusion, or without one. */
function settled(replies: TaskComment[], answer: TaskComment | null): TaskDiscussionThread[] {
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
const WAITING = talk([`${ME}-${12 * MINUTE}`]);

/** Drafts that end with the page. */
function draftsOf(initial: TaskCommentDrafts): TaskCommentDraftStore {
  const store = createStore<TaskCommentDrafts>(() => initial);
  return {
    getState: store.getState,
    getInitialState: store.getInitialState,
    subscribe: store.subscribe,
    write(target, taskId, text) {
      const { [target]: _before, ...others } = store.getState();
      store.setState(text ? { ...others, [target]: { taskId, text } } : others, true);
    },
    giveBack: () => false,
  };
}

const NOTHING_WRITTEN: TaskCommentDrafts = {};
const REFUSED: TaskCommentDrafts = {
  [`task:${TASK.id}`]: {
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
}: {
  readonly pointed?: PointedComment;
  readonly threads?: readonly TaskDiscussionThread[];
  readonly offline?: boolean;
  readonly written?: TaskCommentDrafts;
}) {
  const [drafts] = useState(() => draftsOf(written));
  return (
    <div className="w-170">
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
        }}
        loading={false}
        settled
        pointed={pointed}
        onPost={noop}
      />
    </div>
  );
}

/** A field gets its focus and its text the way a person gives them. */
function Written({
  text,
  reply = false,
  children,
}: {
  readonly text: string;
  readonly reply?: boolean;
  readonly children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let frame = 0;
    const deadline = performance.now() + 5_000;
    function write() {
      const place = box.current;
      const field = place?.querySelector<HTMLElement>("[role=textbox]");
      const ready =
        field && (!reply || (field.closest("li") && field.contains(document.activeElement)));
      if (!ready) {
        if (performance.now() < deadline) frame = requestAnimationFrame(write);
        return;
      }
      field.focus();
      const data = new DataTransfer();
      data.setData("text/plain", text);
      field.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true }));
    }
    if (reply) box.current?.querySelector<HTMLButtonElement>("li > button")?.click();
    frame = requestAnimationFrame(write);
    return () => cancelAnimationFrame(frame);
  }, [text, reply]);
  return <div ref={box}>{children}</div>;
}

export const taskActivityEntries = {
  "task-activity": {
    covers: [],
    render: () => (
      <>
        <GalleryState title="A discussion" code="state=open">
          <Activity />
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
          <Activity />
        </Written>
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
} satisfies GalleryGroup;
