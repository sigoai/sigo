import { expect, test } from "vitest";

import { attemptWaits } from "./attempt-waits.ts";
import { localTaskHome } from "./local-task-home.ts";
import type { LocalTask, TaskAttempt, TaskAttemptState } from "./local-tasks.ts";

const attempt = (state: TaskAttemptState, limitResetsAt?: number): TaskAttempt => ({
  id: state,
  state,
  requirementsVersion: 1,
  createdAt: 1,
  ...(limitResetsAt !== undefined && { limitResetsAt }),
});

function task(id: string, ...attempts: readonly TaskAttempt[]): LocalTask {
  return {
    id,
    botId: "iris",
    title: `Task ${id}`,
    description: "",
    checklist: [],
    requirementsVersion: 1,
    state: "working",
    attempts,
    revisions: [],
    openDecisions: [],
    agentRequests: [],
  };
}

test("only the latest Attempt of a Task says what the Task waits for, oldest Task first", () => {
  const now = new Date(2026, 0, 5, 9).getTime();
  const limitResetsAt = new Date(2026, 0, 5, 15, 40).getTime();
  const waits = attemptWaits(
    [
      task("new", attempt("waiting_for_limit", limitResetsAt)),
      task("running", attempt("delivered"), attempt("running")),
      task("old", attempt("lost"), attempt("queued")),
      task("empty"),
    ],
    now,
  );
  expect(waits.map(({ taskTitle, state }) => [taskTitle, state])).toEqual([
    ["Task old", "Queued"],
    ["Task new", "Waiting for agent limit"],
  ]);
  expect(waits[1]?.until).toMatch(/^Goes on at \D*(15|03):40/);
  expect(waits[1]?.until).not.toContain("Jan");
});

test("a reset on another day names the day", () => {
  const now = new Date(2026, 0, 5, 9).getTime();
  const limitResetsAt = new Date(2026, 0, 8, 9).getTime();
  const waiting = [task("t", attempt("waiting_for_limit", limitResetsAt))];
  const elsewhere = attemptWaits(waiting, now)[0]?.until;
  expect(elsewhere).toContain("8");
  expect(elsewhere).not.toBe(attemptWaits(waiting, limitResetsAt)[0]?.until);
});

test("work whose terminal cannot be reached says so before anything else", () => {
  const away = (id: string, state: TaskAttemptState): LocalTask => ({
    ...task(id, attempt(state)),
    coreUnreachable: true,
  });
  const waits = attemptWaits([away("limit", "waiting_for_limit"), away("work", "running")], 0);
  expect(waits.map(({ taskTitle, state, until }) => [taskTitle, state, until])).toEqual([
    ["Task work", "Its terminal cannot be reached", "Goes on by itself when it can"],
    ["Task limit", "Its terminal cannot be reached", "Goes on by itself when it can"],
  ]);
  expect(attemptWaits([task("work", attempt("running"))], 0)).toEqual([]);
});

const terminal = (terminalId: string) => ({ coreId: "core", terminalId });

test("text of the owner in the field of the agent says how to end the wait, and where", () => {
  const held = {
    ...attempt("running"),
    messageWaits: "unsent_text" as const,
    botTerminal: terminal("bot"),
  };
  expect(attemptWaits([task("work", held)], 0)).toEqual([
    {
      key: "work:running",
      taskTitle: "Task work",
      state: "Your text is in the agent\u2019s message field",
      until: "Send or clear it, and the agent goes on",
      terminal: terminal("bot"),
    },
  ]);
  const lent = { ...held, lentTerminal: terminal("lent") };
  expect(attemptWaits([task("work", lent)], 0)[0]?.terminal).toEqual(terminal("lent"));
  const unread = { ...held, messageWaits: "field_not_readable" as const };
  expect(attemptWaits([task("work", unread)], 0)[0]).toMatchObject({
    state: "Sigo cannot read the agent\u2019s message field",
    until: "Open the terminal to see what it waits for",
  });
});

test("the card of a lent Task says it already while the Task itself waits for the field", () => {
  const held = { ...attempt("running"), messageWaits: "unsent_text" as const };
  const lent = {
    terminal: terminal("lent"),
    terminalTitle: "wrap-up",
    inUse: true,
    lentAt: 0,
    lentOn: "",
    giving: "waits_for_field" as const,
  };
  expect(attemptWaits([{ ...task("work", held), lent }], 0)).toEqual([]);
});

test("Bot home says the same in its row", () => {
  const note = (of: LocalTask) => localTaskHome([of], 0).working[0]?.note;
  expect(note(task("a", attempt("queued")))).toBe("queued");
  expect(note(task("b", attempt("waiting_for_limit")))).toBe("waiting for agent limit");
  expect(note({ ...task("c", attempt("running")), coreUnreachable: true })).toBe(
    "its terminal cannot be reached",
  );
  expect(note(task("d", { ...attempt("running"), messageWaits: "unsent_text" }))).toBe(
    "your text is in the agent\u2019s message field",
  );
});
