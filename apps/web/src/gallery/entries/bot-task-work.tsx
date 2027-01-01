import { createOutgoingMessages } from "@sigo/bots/client";
import type { BotActionTarget } from "@sigo/bots/headless";
import { DaemonRpcError, StatusCode } from "@sigo/daemon-protocol";
// oxlint-disable-next-line sigo/no-test-doubles -- The Gallery is a development page; production bundles leave it out.
import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";

import { TaskWorkPeek } from "../../features/bots/task-work-peek.tsx";
import { GALLERY_NOW } from "../fixtures.ts";
import { GalleryState } from "../gallery-frame.tsx";
import { IRIS, SAID } from "./bot-tasks-fixtures.ts";

const NOW = GALLERY_NOW.getTime();
const noop = () => undefined;

/** What Claude Code wrote down about a Task (TaskWorkPeek board). */
const WORK_ROWS = [
  {
    id: "w1",
    at: NOW - 50 * 60_000,
    kind: {
      case: "you",
      value: {
        text: "Fix the pay button on the checkout page. It does not respond to clicks in Safari.",
      },
    },
  },
  {
    id: "w2",
    kind: {
      case: "reply",
      value: {
        text: "I will reproduce the click in Safari 17 first, then look at how the pay window opens.",
      },
    },
  },
  {
    id: "w3",
    opens: true,
    kind: { case: "steps", value: { line: "Read 6 files, ran 2 commands" } },
  },
  {
    id: "w4",
    kind: {
      case: "reply",
      value: {
        text: "The pay window now opens in the click in Safari 16 and 17, and only once. Chrome and Firefox behave as before.",
      },
    },
  },
];

/** A computer that knows one conversation about a Task, and what Claude Code did on it. */
const OUTGOING = createOutgoingMessages();
export const TARGET: BotActionTarget = {
  outgoing: () => OUTGOING,
  environmentId: IRIS.environmentId,
  environmentKey: "gallery",
  snapshots: {
    readPresence: async () => null,
    readConversation: async () => null,
    readArchivePage: async () => null,
  },
  rpc: createFakeRpcClient(({ method, input }) => {
    if (method === "ReadAttemptWork") {
      if ((input as { attemptId: string }).attemptId === "gone")
        return Promise.reject(new DaemonRpcError(StatusCode.NOT_FOUND, "not_found", "gone"));
      return Promise.resolve({ rows: WORK_ROWS, older: false });
    }
    if (method !== "GetBotConversation")
      return Promise.reject(new Error("The Gallery has no computer."));
    return Promise.resolve({
      items: SAID.map((item) => Object.assign({ payloadJson: JSON.stringify(item) }, item)),
    });
  }),
};

export function TaskWorkGallery() {
  return (
    <GalleryState
      title="What the agent of a Task did: read, removed by the agent, and on a computer that is offline"
      code="peek=done|gone|offline"
    >
      {(["done", "gone", "offline"] as const).map((state) => (
        <div key={state} className="relative h-120 w-180 overflow-hidden rounded-card">
          <TaskWorkPeek
            target={TARGET}
            computer="MacBook Pro"
            offline={state === "offline"}
            work={{
              title: "Fix Safari pay click",
              agentName: "Claude Code",
              taskId: "t1",
              attemptId: state,
              agent: "claude-code",
              endedAt: NOW - 12 * 60_000,
            }}
            onClose={noop}
          />
        </div>
      ))}
    </GalleryState>
  );
}
