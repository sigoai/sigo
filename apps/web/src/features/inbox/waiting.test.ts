import { APPROVAL_LIFETIME_MS } from "@sigo/access/contract";
import type { BotDecisionCardView, LocalTask, LocalTaskInboxEntry } from "@sigo/bots/contract";
import { cardAsks, taskAsks } from "@sigo/bots/headless";
import { readVectors } from "@sigo/golden-vectors/io";
import {
  inboxGroupOf,
  NO_INBOX_MARK,
  type InboxEntry,
  type OperationApproval,
} from "@sigo/terminals/contract";
import type { WorkspaceInboxItem, WorkspaceInboxMention } from "@sigo/workspaces/contract";
import { expect, test } from "vitest";
import { z } from "zod";

import { accountInboxView, type AccountComputerInbox } from "./inbox-view.ts";
import { answerPlace, nextWaiting, placeCounts, waitingThings } from "./waiting.ts";

const since = z.number().int();
const decisionSchema = z.strictObject({
  kind: z.enum(["question", "guardrail", "failure", "review"]),
  id: z.string(),
  since,
  lentTerminal: z.string().nullable(),
});
const computerSchema = z.strictObject({
  id: z.string(),
  connected: z.boolean(),
  agents: z.array(
    z.strictObject({
      core: z.string(),
      terminal: z.string(),
      state: z.enum(["needs_you", "error", "in_progress", "done", "idle"]),
      since,
      snoozedUntil: since.nullable(),
      muted: z.boolean(),
      lentTo: z.string().nullable(),
      withoutTab: z.boolean(),
    }),
  ),
  devices: z.array(z.strictObject({ id: z.string(), expiresAt: since })),
  operations: z.array(
    z.strictObject({
      id: z.string(),
      state: z.enum(["pending", "executing", "approved", "declined"]),
      since,
    }),
  ),
  bots: z.array(
    z.strictObject({
      id: z.string(),
      cards: z.array(
        z.strictObject({
          id: z.string(),
          kind: z.enum(["question", "guardrail", "setting"]),
          state: z.enum(["pending", "answered"]),
          since,
        }),
      ),
      tasks: z.array(
        z.strictObject({
          id: z.string(),
          decisions: z.array(decisionSchema),
          keptWorktreeSince: since.nullable(),
        }),
      ),
    }),
  ),
});
const workspaceSchema = z.strictObject({
  id: z.string(),
  requests: z.array(
    z.strictObject({
      kind: z.enum(["invitation", "access_request", "ownership_transfer"]),
      id: z.string(),
      since,
    }),
  ),
  mentions: z.array(z.strictObject({ task: z.string(), since, read: z.boolean() })),
  updates: z.array(z.strictObject({ id: z.string(), since })),
});
const table = z
  .strictObject({
    now: since,
    deviceRequestLifetimeMs: z.number(),
    scenarios: z.array(
      z.strictObject({
        name: z.string(),
        computers: z.array(computerSchema),
        workspaces: z.array(workspaceSchema),
        expected: z.strictObject({
          counts: z.strictObject({
            bots: z.number(),
            terminals: z.number(),
            workspaces: z.number(),
          }),
          next: z.array(z.strictObject({ thing: z.string(), opens: z.string() })),
        }),
      }),
    ),
  })
  .parse(readVectors("inbox/waiting.json"));

type Computer = z.infer<typeof computerSchema>;
type Task = Computer["bots"][number]["tasks"][number];
type Workspace = z.infer<typeof workspaceSchema>;

/** The Inbox of a computer as its Host daemon reports it. */
function inboxOf({ id, connected, agents, operations }: Computer): AccountComputerInbox {
  const entries = agents.map((agent): InboxEntry => {
    const { core, terminal, state, lentTo, withoutTab } = agent;
    return {
      reference: { environmentId: id, coreId: core, terminalId: terminal },
      createdAt: 1,
      group: inboxGroupOf(state),
      state,
      title: terminal,
      agent: "claude",
      kind: null,
      message: null,
      progress: null,
      since: agent.since,
      turn: 1,
      parent: null,
      cwd: null,
      request: null,
      mark: { ...NO_INBOX_MARK, snoozedUntil: agent.snoozedUntil, muted: agent.muted },
      ...(withoutTab && { detached: true as const }),
      ...(lentTo && {
        loan: {
          botId: lentTo,
          botName: lentTo,
          avatar: { seed: 1, tone: 1 },
          answering: state === "in_progress",
        },
      }),
    };
  });
  const approvals = operations.map((operation): OperationApproval => ({
    id: operation.id,
    origin: "Terminal",
    agent: "claude",
    terminal: { environmentId: id, coreId: "core", terminalId: "asker" },
    action: "End",
    target: "other",
    createdAt: operation.since,
    expiresAt: operation.since + 1,
    state: operation.state,
  }));
  return {
    computer: { id, name: id, online: connected, lastSeenAt: null },
    inbox: { entries, fallback: null, approvals },
    connected,
    refused: undefined,
  };
}

/** The Task as `ListLocalTasks` has it, and its entry in the Inbox when it has one. */
function localTask(botId: string, { id, decisions, keptWorktreeSince }: Task) {
  const attemptOf = (index: number, asked: Task["decisions"][number]) =>
    asked.kind === "failure" ? asked.id : `attempt-${index}`;
  const task: LocalTask = {
    id,
    botId,
    title: id,
    description: "",
    checklist: [],
    requirementsVersion: 1,
    state: "needs_you",
    attempts: decisions.map((asked, index) => ({
      id: attemptOf(index, asked),
      state: asked.kind === "failure" ? "lost" : "running",
      origin: "dispatched",
      requirementsVersion: 1,
      createdAt: 1,
      endedAt: asked.since,
      ...(asked.lentTerminal && {
        lentTerminal: { coreId: "core", terminalId: asked.lentTerminal },
      }),
    })),
    revisions: decisions
      .filter(({ kind }) => kind === "review")
      .map((asked) => ({
        number: Number(asked.id.slice(1)),
        attemptId: "attempt-0",
        review: "open",
        summary: "",
        presentedAt: asked.since,
      })),
    openDecisions: decisions.map((asked) => {
      if (asked.kind === "review")
        return { kind: "review", revision: Number(asked.id.slice(1)) } as const;
      if (asked.kind === "failure") return { kind: "failure", attemptId: asked.id } as const;
      return { kind: asked.kind, requestId: asked.id } as const;
    }),
    keptWorktrees: [],
    agentRequests: decisions.flatMap((asked, index) =>
      asked.kind === "question" || asked.kind === "guardrail"
        ? [
            {
              id: asked.id,
              attemptId: attemptOf(index, asked),
              kind: "question" as const,
              state: "waits_for_owner" as const,
              about: "",
              command: "",
              files: [],
              questions: [],
              canApprove: false,
              answeredByBot: false,
              answer: "",
              correction: "",
              correctionWaiting: false,
              askedAt: asked.since,
              cut: false,
            },
          ]
        : [],
    ),
  };
  const first = decisions.find(({ lentTerminal }) => lentTerminal === null);
  const base = { taskId: id, botId, title: id };
  let entry: LocalTaskInboxEntry | undefined;
  if (first) entry = { ...base, waitsFor: first.kind, since: first.since };
  else if (keptWorktreeSince !== null)
    entry = { ...base, waitsFor: "kept_worktree", since: keptWorktreeSince };
  return { task, entry };
}

const cardView = (botId: string, card: Computer["bots"][number]["cards"][number]) =>
  ({
    id: card.id,
    botId,
    version: 1,
    kind: card.kind,
    status: card.state,
    createdAt: card.since,
    updatedAt: card.since,
    payload: { title: card.id, prompt: "", options: [] },
  }) as unknown as BotDecisionCardView;

function asksOf({ id: environmentId, bots }: Computer) {
  return bots.flatMap(({ id: botId, cards, tasks }) =>
    [
      ...cardAsks(
        cards.map((card) => cardView(botId, card)),
        false,
      ),
      ...tasks.flatMap((it) => {
        const { task, entry } = localTask(botId, it);
        return entry ? taskAsks(entry, task) : [];
      }),
    ].map((ask) => Object.assign({}, ask, { environmentId, bot: undefined })),
  );
}

const identity = ({ id }: Workspace) => ({ id, name: id, color: "tile-1" as const });

function requestOf(
  workspace: Workspace,
  { kind, id, since: createdAt }: Workspace["requests"][number],
): WorkspaceInboxItem {
  const base = { id, createdAt, workspace: identity(workspace) };
  switch (kind) {
    case "invitation":
      return {
        ...base,
        kind,
        inviterName: "Ann",
        role: "member",
        canJoin: true,
        expiresAt: createdAt + 1,
      };
    case "access_request":
      return {
        ...base,
        kind,
        requester: { accountId: "ann", name: "Ann", email: "ann@example.com" },
        message: null,
      };
    case "ownership_transfer":
      return { ...base, kind, fromName: "Ann", canOwn: true, ownedWorkspaceCount: 0 };
  }
}

function thingsOf({ computers, workspaces }: (typeof table.scenarios)[number]) {
  const online = computers.filter(({ connected }) => connected);
  const view = accountInboxView(
    computers.map(inboxOf),
    new Set(computers.map(({ id }) => id)),
    table.now,
  );
  return waitingThings(
    {
      agents: view.waiting,
      approvals: view.approvals,
      devices: online.map(({ id, devices }) => ({
        environmentId: id,
        requests: devices.map((device) => ({
          deviceId: device.id,
          name: null,
          kind: null,
          code: "2222-2222",
          expiresAt: device.expiresAt,
        })),
      })),
      asks: online.flatMap(asksOf),
      requests: workspaces.flatMap((workspace) =>
        workspace.requests.map((item) => requestOf(workspace, item)),
      ),
      // The Service names unread mentions only, and ordinary updates are no part of the Inbox.
      mentions: workspaces.flatMap((workspace) =>
        workspace.mentions
          .filter(({ read }) => !read)
          .map(({ task, since: at }): WorkspaceInboxMention => ({
            workspace: identity(workspace),
            taskKey: task,
            taskTitle: task,
            commentId: task,
            actorName: null,
            via: null,
            excerpt: "",
            at,
            since: at,
          })),
      ),
    },
    table.now,
  );
}

test("the lifetime of a device request is the one that the table was written for", () => {
  expect(APPROVAL_LIFETIME_MS).toBe(table.deviceRequestLifetimeMs);
});

test.each(table.scenarios)("$name", (scenario) => {
  const things = thingsOf(scenario);
  const { counts, next } = scenario.expected;
  expect(placeCounts(things)).toEqual(counts);
  expect(next).toHaveLength(counts.bots + counts.terminals + counts.workspaces);

  let last: ReturnType<typeof nextWaiting>;
  const walked = next.map(() => {
    last = nextWaiting(things, last);
    return last && { thing: last.key, opens: answerPlace(last) };
  });
  expect(walked).toEqual(next);
  // After the last one it starts again.
  expect(nextWaiting(things, last)?.key).toBe(next[0]?.thing);
});

test("Next goes on from the same point when what it opened was settled", () => {
  const scenario = table.scenarios.find(({ name }) => name.startsWith("every kind"));
  const things = thingsOf(scenario!);
  const [first, second, third] = things;
  expect(nextWaiting([first!, ...things.slice(2)], second)?.key).toBe(third?.key);
});
