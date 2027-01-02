import { BOT_CONVERSATION_PROTOCOL_VERSION } from "@sigo/bots/contract";
import {
  DeliveryReviewState,
  LocalTaskState,
  LocalTaskWait,
  TaskAttemptOrigin,
  TaskAttemptState,
} from "@sigo/daemon-protocol";
import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";

const CREATED_AT = 1_734_200_000_000;

const bot = (id: string, name: string, environmentId = "env-local") => ({
  id,
  ownerConversationId: id,
  ownerConversationScope: "main" as const,
  environmentId,
  name,
  preset: "blank",
  avatar: { seed: 5, tone: 2 },
  responsibility: "Keep builds green",
  runtime: "local",
  agentDriver: "claude-code",
  status: "active",
  createdAt: CREATED_AT,
  updatedAt: CREATED_AT,
  lastActivityAt: CREATED_AT,
  lastMessagePreview: "",
  lastMessageSeq: 0,
  readSeq: 0,
  unread: false,
  needsYouCount: 0,
  inProgressCount: 0,
  hasPausedAt: false,
  pausedAt: 0,
  soulUpdatedAt: CREATED_AT,
  soulUpdatedBy: "user",
  memoryUpdatedAt: CREATED_AT,
  memoryUpdatedBy: "user",
  memoryNoteCount: 0,
  autonomyLevel: "answer_for_me",
  guardrails: [],
});

/** Host daemon double that starts with no Bots and creates the first one. */
export function serveCreateBot(environmentId = "env-local") {
  return serveBots(environmentId, {});
}

/** Host daemon double with these Bots, by id. It stays online and leaves every other request open. */
export function serveBots(environmentId: string, names: Readonly<Record<string, string>>) {
  return createFakeRpcClient(
    ({ method, input }) => {
      if (method === "CreateBot")
        return {
          bot: bot("bot_created00001", String(input["name"]), environmentId),
          items: [],
          documents: [],
        };
      if (method === "ListBots")
        return {
          environmentId,
          revision: 1,
          bots: Object.entries(names).map(([id, name]) => bot(id, name, environmentId)),
        };
      if (method === "GetBot") {
        const id = String(input["botId"]);
        return {
          protocolVersion: BOT_CONVERSATION_PROTOCOL_VERSION,
          outsideConversations: [],
          bot: bot(id, names[id] ?? "", environmentId),
          documents: [],
        };
      }
      if (method === "GetBotConversation") return { items: [] };
      return new Promise(() => undefined);
    },
    // oxlint-disable-next-line require-yield -- an open stream without messages
    async function* ({ signal }) {
      await new Promise((resolve) => signal?.addEventListener("abort", resolve, { once: true }));
    },
  );
}

const LOCAL_TASK = {
  id: "t1",
  title: "Fix the login page",
  description: "",
  checklist: [],
  requirementsVersion: 1,
  attempts: [
    {
      id: "a1",
      state: TaskAttemptState.DELIVERED,
      origin: TaskAttemptOrigin.DISPATCHED,
      requirementsVersion: 1,
      createdAt: 1000,
      startedAt: 2000,
      endedAt: 3000,
    },
  ],
};

/**
 * Host daemon double with one Bot whose Local Task `Fix the login page` waits with its result `r1`.
 * `settle` is an answer on another device.
 */
export function serveWaitingTask(environmentId: string, botId: string, name: string) {
  const accepted: string[] = [];
  const pushes: ((frame: object) => void)[] = [];
  let open = true;
  const task = () => ({
    ...LOCAL_TASK,
    botId,
    state: open ? LocalTaskState.NEEDS_YOU : LocalTaskState.DONE,
    revisions: [
      {
        number: 1,
        attemptId: "a1",
        review: open ? DeliveryReviewState.OPEN : DeliveryReviewState.ACCEPTED,
        summary: "Fixed it",
        presentedAt: 3000,
        ...(!open && { answer: { answeredAt: 4000, feedback: "" } }),
      },
    ],
    openDecisions: open ? [{ decision: { case: "reviewRevision", value: 1 } }] : [],
  });
  const event = (kind: string) => ({
    kind,
    eventJson: JSON.stringify({
      kind,
      revision: open ? 1 : 2,
      protocolVersion: BOT_CONVERSATION_PROTOCOL_VERSION,
      environmentId,
      bots: [{ ...bot(botId, name, environmentId), pausedAt: null }],
    }),
    inbox: {
      reset: kind === "snapshot",
      localTasks: {
        entries: open
          ? [
              {
                taskId: LOCAL_TASK.id,
                botId,
                title: LOCAL_TASK.title,
                waitsFor: LocalTaskWait.REVIEW,
                since: 3000,
              },
            ]
          : [],
      },
    },
  });
  function settle() {
    open = false;
    for (const push of pushes) push(event("bots_updated"));
  }
  const rpc = createFakeRpcClient(
    ({ method, input }) => {
      if (method === "ListLocalTasks") return { tasks: [task()] };
      if (method === "AcceptDelivery") {
        accepted.push(`${String(input["taskId"])} r${String(input["revision"])}`);
        settle();
        return { task: task() };
      }
      return new Promise(() => undefined);
    },
    async function* ({ method, signal }) {
      if (method !== "StreamBots") {
        await new Promise((resolve) => signal?.addEventListener("abort", resolve, { once: true }));
        return;
      }
      const frames: object[] = [event("snapshot")];
      let wake: () => void = () => undefined;
      signal?.addEventListener("abort", () => wake(), { once: true });
      pushes.push((frame) => {
        frames.push(frame);
        wake();
      });
      for (;;) {
        yield* frames.splice(0);
        if (signal?.aborted) return;
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
      }
    },
  );
  return { rpc, accepted, settle };
}
