import { describe, expect, test } from "vitest";

import { toChatEntries, workedFor } from "./chat-entries.ts";
import { chatStep } from "./chat-step.ts";

describe("toChatEntries", () => {
  test("maps user and assistant entries to the chat view, keeping source ids", () => {
    expect(
      toChatEntries([
        { id: "u1", kind: "user", text: "hi" },
        { id: "a1", kind: "assistant", text: "hello **there**" },
      ]),
    ).toEqual([
      { kind: "user", id: "u1", text: "hi" },
      // The turn has finished, so its only message is its answer.
      { kind: "markdown", id: "a1", text: "hello **there**", answer: true },
    ]);
  });

  test("joins streamed chunks to the message or thinking they continue", () => {
    const entries = [
      { id: "u1", kind: "user", text: "write a haiku" },
      { id: "t1", kind: "thinking", text: "Counting " },
      { id: "t2", kind: "thinking", text: "syllables.", continues: true },
      { id: "m1", kind: "assistant", text: "Old pond, " },
      { id: "m2", kind: "assistant", text: "a frog jumps", continues: true },
      { id: "m3", kind: "assistant", text: " in.", continues: true },
    ] as const;
    // Normal leaves thinking out (decision 0150).
    expect(toChatEntries([...entries])).toEqual([
      { kind: "user", id: "u1", text: "write a haiku" },
      { kind: "markdown", id: "m1", text: "Old pond, a frog jumps in.", answer: true },
    ]);
    // Detailed shows it, open.
    expect(toChatEntries([...entries], { view: "detailed" })[1]).toEqual({
      kind: "tools",
      id: "t1",
      fold: false,
      tools: [
        {
          id: "t1",
          kind: "thinking",
          label: "Thinking",
          thoughts: ["Counting syllables."],
          defaultExpanded: true,
        },
      ],
    });
  });

  test("maps a compaction to a boundary stamped with its local clock time", () => {
    const at = new Date(2026, 11, 9, 12, 40).toISOString();
    expect(toChatEntries([{ id: "c1", kind: "compaction", text: "kept", at }])).toEqual([
      { kind: "compaction", id: "c1", text: "kept", time: "12:40" },
    ]);
  });

  test("marks a conversation switch with a New conversation divider that ends the turn before it", () => {
    const at = new Date(2026, 11, 10, 9, 5).toISOString();
    const chat = toChatEntries([
      {
        id: "c1",
        kind: "tool_call",
        toolUseId: "t1",
        tool: "command",
        name: "Bash",
        text: "sleep 9",
      },
      { id: "new-conversation-1", kind: "new_conversation", text: "", at },
    ]);
    expect(chat[1]).toEqual({
      kind: "separator",
      id: "new-conversation-1",
      label: "New conversation",
      time: "09:05",
    });
    // The call never got its result before the switch, so it no longer shows as running.
    expect(chat[0]).toMatchObject({ kind: "tools", tools: [{ status: "interrupted" }] });
  });

  test("gives thinking with no text no row, so it neither shows nor joins a group", () => {
    const entries = [
      { id: "a1", kind: "assistant", text: "Looking" },
      { id: "k1", kind: "thinking", text: "  " },
      { id: "a2", kind: "assistant", text: "Done" },
    ] as const;
    expect(toChatEntries([...entries], { view: "detailed" }).map(({ id }) => id)).toEqual([
      "a1",
      "a2",
    ]);
  });

  describe("background commands and monitors (decision 0121)", () => {
    const user = { id: "u1", kind: "user" as const, text: "Run the gate" };
    const call = {
      id: "c1",
      kind: "tool_call" as const,
      toolUseId: "t-c1",
      tool: "command" as const,
      name: "Bash",
      text: "pnpm check",
      description: "Run the full check",
      at: "2026-12-14T10:00:00.000Z",
    };
    const started = {
      id: "r1",
      kind: "tool_result" as const,
      toolUseId: "t-c1",
      status: "done" as const,
      text: "",
      lineCount: 0,
      background: true,
      taskId: "bq1",
    };
    const answer = { id: "a1", kind: "assistant" as const, text: "Started the gate." };
    const rowOf = (chat: ReturnType<typeof toChatEntries>) =>
      chat
        .flatMap((entry) => (entry.kind === "tools" ? entry.tools : []))
        .find((tool) => tool.id === "c1");

    test("runs on after its call returned", () => {
      const chat = toChatEntries([user, call, started, answer]);
      expect(rowOf(chat)).toMatchObject({
        status: "running",
        background: true,
        summary: "Running in the background",
        backgroundTask: { description: "Run the full check", latest: "pnpm check" },
      });
      expect(rowOf(chat)).not.toHaveProperty("backgroundTask.durationMs");
    });

    test("ends with its finish notice, or when the agent stops it", () => {
      const failed = {
        id: "n1",
        kind: "notice" as const,
        text: 'Background command "pnpm check" failed with exit code 1',
        tone: "failed" as const,
        midTurn: true,
        toolUseId: "t-c1",
        at: "2026-12-14T10:08:12.000Z",
      };
      const failedRow = rowOf(toChatEntries([user, call, started, failed, answer]));
      // The strip times it from its call to the notice (decision 0136).
      // A failed background task's reason is its outcome, drawn in danger (decision 0151).
      expect(failedRow).toMatchObject({
        status: "failed",
        outcome: failed.text,
        backgroundTask: { latest: failed.text, durationMs: 492_000 },
      });
      const stop = {
        id: "c2",
        kind: "tool_call" as const,
        toolUseId: "t-c2",
        tool: "other" as const,
        name: "TaskStop",
        text: "bq1",
        input: [{ key: "task_id", value: "bq1" }],
        stops: "bq1",
      };
      const stopped = toChatEntries([user, call, started, stop, answer]);
      expect(rowOf(stopped)).toMatchObject({ status: "interrupted", summary: "Stopped" });
    });

    test("a monitor is named by its description, its script under it (decision 0136)", () => {
      const monitor = {
        id: "c1",
        kind: "tool_call" as const,
        toolUseId: "t-c1",
        tool: "other" as const,
        name: "Monitor",
        text: "Watch the gallery build",
        input: [
          { key: "description", value: "Watch the gallery build" },
          { key: "command", value: "tail -f gallery.log\n| grep error" },
        ],
        script: "tail -f gallery.log\n| grep error",
      };
      expect(rowOf(toChatEntries([user, monitor, started], { live: true }))).toMatchObject({
        label: "Monitor",
        backgroundTask: { description: "Watch the gallery build", latest: "tail -f gallery.log" },
      });
    });

    test("a monitor's event keeps what it saw as the notice's preview", () => {
      const event = {
        id: "n2",
        kind: "notice" as const,
        text: 'Monitor event: "CI results"',
        tone: "stopped" as const,
        result: "Boss CI/CD: failure",
      };
      expect(toChatEntries([event])[0]).toMatchObject({
        kind: "notice",
        preview: "Boss CI/CD: failure",
      });
    });
  });

  describe("finished turns (decision 0150)", () => {
    const at = (minute: number, second: number) =>
      new Date(2026, 11, 10, 9, minute, second).toISOString();
    const call = (id: string, minute: number, second: number) => ({
      id,
      kind: "tool_call" as const,
      toolUseId: `t-${id}`,
      tool: "command" as const,
      name: "Bash",
      text: "ls",
      at: at(minute, second),
    });
    const turn = [
      { id: "u1", kind: "user" as const, text: "Fix it", at: at(42, 0) },
      { id: "k1", kind: "thinking" as const, text: "Look first.", at: at(42, 3) },
      call("c1", 42, 5),
      { id: "a1", kind: "assistant" as const, text: "Found it.", at: at(43, 0) },
      call("c2", 44, 0),
      call("c3", 44, 30),
      { id: "a2", kind: "assistant" as const, text: "Fixed.", at: at(46, 10) },
      { id: "a3", kind: "assistant" as const, text: "Tests pass.", at: at(46, 12) },
    ];

    test("keep the agent's text and each run in place; the last message says how long the turn took", () => {
      const chat = toChatEntries(turn);
      expect(chat.map(({ kind, id }) => [kind, id])).toEqual([
        ["user", "u1"],
        ["tools", "c1"],
        ["markdown", "a1"],
        ["tools", "c2"],
        ["markdown", "a2"],
        ["markdown", "a3"],
      ]);
      // A run of two or more calls is one line; a lone call keeps its own row (decision 0101).
      expect(chat[1]).toMatchObject({ fold: false });
      expect(chat[3]).toMatchObject({ fold: true });
      expect(chat[2]).not.toHaveProperty("answer");
      expect(chat[4]).toMatchObject({ answer: true });
      expect(chat[4]).not.toHaveProperty("worked");
      expect(chat[5]).toMatchObject({ time: "09:46", answer: true, worked: "Worked 4m 12s" });
    });

    test("Detailed shows every call as its own row, open", () => {
      const chat = toChatEntries(turn, { view: "detailed" });
      expect(chat.map(({ id }) => id)).toEqual(["u1", "k1", "a1", "c2", "a2", "a3"]);
      expect(chat[3]).toMatchObject({
        fold: false,
        tools: [{ defaultExpanded: true }, { defaultExpanded: true }],
      });
    });

    test("leave a turn still running without an answer or its time", () => {
      const chat = toChatEntries(turn, { live: true });
      expect(chat.map(({ id }) => id)).toEqual(["u1", "c1", "a1", "c2", "a2", "a3"]);
      expect(chat.some((entry) => "answer" in entry || "worked" in entry)).toBe(false);
    });

    test("keep a compaction during the turn among its steps, and one after the answer between turns", () => {
      const compaction = { id: "x1", kind: "compaction" as const, text: "kept", at: at(43, 30) };
      const chat = toChatEntries([...turn.slice(0, 3), compaction, ...turn.slice(3)]);
      expect(chat.map(({ id }) => id)).toEqual(["u1", "c1", "x1", "a1", "c2", "a2", "a3"]);
      expect(chat.at(-1)).toMatchObject({ worked: "Worked 4m 12s" });
      expect(
        toChatEntries([...turn, compaction])
          .map(({ kind }) => kind)
          .at(-1),
      ).toBe("compaction");
    });

    test("start a turn at a background task's notice, but keep one that arrived mid-turn among the steps", () => {
      const notice = (id: string, midTurn: boolean) => ({
        id,
        kind: "notice" as const,
        text: "Background command completed",
        tone: "done" as const,
        midTurn,
        at: at(43, 10),
      });
      const midTurn = toChatEntries([...turn.slice(0, 4), notice("n1", true), ...turn.slice(4)]);
      expect(midTurn.map(({ id }) => id)).toEqual(["u1", "c1", "a1", "n1", "c2", "a2", "a3"]);
      expect(midTurn.at(-1)).toMatchObject({ worked: "Worked 4m 12s" });
      const between = toChatEntries([
        ...turn,
        notice("n2", false),
        call("c9", 50, 0),
        { id: "a9", kind: "assistant", text: "Suite passed.", at: at(50, 30) },
      ]);
      expect(between.slice(6).map(({ kind, id }) => [kind, id])).toEqual([
        ["notice", "n2"],
        ["tools", "c9"],
        ["markdown", "a9"],
      ]);
      expect(between[6]).toMatchObject({ text: "Background command completed", time: "09:43" });
      expect(between.at(-1)).toMatchObject({ worked: "Worked 7m 20s" });
    });

    test("a turn with only an answer says nothing about work", () => {
      const chat = toChatEntries([
        { id: "u2", kind: "user", text: "Thanks", at: at(47, 0) },
        { id: "a4", kind: "assistant", text: "You're welcome.", at: at(47, 2) },
      ]);
      expect(chat[1]).toMatchObject({ answer: true });
      expect(chat[1]).not.toHaveProperty("worked");
    });
  });

  test("shows a command as its own row with everything it printed, starting a turn", () => {
    const at = new Date(2026, 11, 10, 12, 46).toISOString();
    const chat = toChatEntries([
      { id: "a0", kind: "assistant", text: "Done." },
      { id: "m1", kind: "command", text: "/cost", at },
      { id: "o1", kind: "command_output", text: "\n  Total cost: $0.42\n  Duration: 4m\n\n" },
      { id: "m2", kind: "command", text: "/review" },
      {
        id: "c1",
        kind: "tool_call",
        toolUseId: "t1",
        tool: "command",
        name: "Bash",
        text: "git diff",
      },
      // Output whose command is not right before it is left out.
      { id: "o2", kind: "command_output", text: "stray" },
      { id: "a1", kind: "assistant", text: "Looks good." },
    ]);
    expect(chat).toEqual([
      { kind: "markdown", id: "a0", text: "Done.", answer: true },
      {
        kind: "command",
        id: "m1",
        command: "/cost",
        output: "  Total cost: $0.42\n  Duration: 4m",
        time: "12:46",
      },
      { kind: "command", id: "m2", command: "/review", time: undefined },
      expect.objectContaining({ kind: "tools", id: "c1" }),
      expect.objectContaining({ kind: "markdown", id: "a1", answer: true, worked: "Worked" }),
    ]);
  });

  test("ends the turn at an interruption, so a call cut off by it reads as interrupted", () => {
    const chat = toChatEntries(
      [
        { id: "u1", kind: "user", text: "Run it" },
        {
          id: "c1",
          kind: "tool_call",
          toolUseId: "t1",
          tool: "command",
          name: "Bash",
          text: "sleep 9",
        },
        { id: "n1", kind: "notice", text: "Interrupted", tone: "stopped" },
      ],
      { live: true },
    );
    expect(chat.map(({ kind }) => kind)).toEqual(["user", "tools", "notice"]);
    expect(chat[1]).toMatchObject({ tools: [{ status: "interrupted" }] });
  });

  test("words the work time in the two largest units, and says only Worked without both times", () => {
    const from = "2026-12-10T09:00:00.000Z";
    expect(workedFor(from, "2026-12-10T09:00:00.400Z")).toBe("Worked 1s");
    expect(workedFor(from, "2026-12-10T09:00:42.000Z")).toBe("Worked 42s");
    expect(workedFor(from, "2026-12-10T09:04:12.000Z")).toBe("Worked 4m 12s");
    expect(workedFor(from, "2026-12-10T12:05:09.000Z")).toBe("Worked 3h 5m");
    expect(workedFor(undefined, from)).toBe("Worked");
    expect(workedFor(from, "later")).toBe("Worked");
  });

  test("carries hook notices, a blocked message's reason, and a compaction's size (decision 0150)", () => {
    const chat = toChatEntries([
      { id: "u1", kind: "user", text: "Ship it" },
      {
        id: "h1",
        kind: "notice",
        text: "Stop hook",
        detail: "pnpm format",
        tone: "hook",
        midTurn: true,
      },
      {
        id: "b1",
        kind: "notice",
        text: "Message blocked by a hook",
        detail: "secrets",
        tone: "blocked",
      },
      { id: "x1", kind: "compaction", text: "kept", tokens: 120_000 },
    ]);
    expect(chat.slice(1)).toEqual([
      {
        kind: "notice",
        id: "h1",
        text: "Stop hook",
        detail: "pnpm format",
        tone: "hook",
        time: undefined,
      },
      {
        kind: "notice",
        id: "b1",
        text: "Message blocked by a hook",
        detail: "secrets",
        tone: "blocked",
        time: undefined,
      },
      { kind: "compaction", id: "x1", text: "kept", time: undefined, tokens: 120_000 },
    ]);
  });

  test("shows only the latest attempt of a retried error", () => {
    const error = (id: string, attempt: number) => ({
      id,
      kind: "notice" as const,
      text: "API error",
      detail: `Overloaded · Retrying in 8s, attempt ${attempt} of 10`,
      tone: "failed" as const,
      midTurn: true,
    });
    const chat = toChatEntries([
      { id: "u1", kind: "user", text: "Go" },
      error("e1", 1),
      error("e2", 2),
      { id: "a1", kind: "assistant", text: "Done." },
    ]);
    expect(chat.map(({ id }) => id)).toEqual(["u1", "e2", "a1"]);
  });

  test("leaves the time off a compaction without a usable timestamp", () => {
    expect(toChatEntries([{ id: "c1", kind: "compaction", text: "kept", at: "soon" }])).toEqual([
      { kind: "compaction", id: "c1", text: "kept", time: undefined },
    ]);
  });
});

describe("toChatEntries subagents", () => {
  const at = (minute: number, second = 0) =>
    new Date(2026, 11, 10, 12, minute, second).toISOString();
  const agent = {
    id: "c1",
    kind: "tool_call" as const,
    toolUseId: "p1",
    tool: "agent" as const,
    name: "Agent",
    agentType: "Review",
    text: "Check ChatThread against its board",
    at: at(40),
  };
  const nested = [
    {
      id: "n1",
      kind: "tool_call" as const,
      toolUseId: "t1",
      tool: "file" as const,
      name: "Read",
      text: "apps/web/src/ui/chat-thread.tsx",
      parent: "p1",
      at: at(40, 5),
    },
    {
      id: "r1",
      kind: "tool_result" as const,
      toolUseId: "t1",
      status: "done" as const,
      text: "",
      lineCount: 40,
      totalLines: 212,
      parent: "p1",
      at: at(40, 6),
    },
    {
      id: "n2",
      kind: "tool_call" as const,
      toolUseId: "t2",
      tool: "command" as const,
      name: "Bash",
      text: "rg -n requestMode apps/web",
      parent: "p1",
      at: at(40, 20),
    },
  ];

  test("nests a subagent's tools under its call, with its latest action while it runs", () => {
    const chat = toChatEntries([{ id: "u1", kind: "user", text: "Audit it" }, agent, ...nested], {
      live: true,
    });
    expect(chat).toEqual([
      { kind: "user", id: "u1", text: "Audit it" },
      {
        kind: "subagent",
        id: "c1",
        agent: {
          type: "Review",
          task: "Check ChatThread against its board",
          meta: "2 tools · 20 s",
          toolCount: 2,
          durationMs: 20_000,
          status: "running",
          activity: { verb: "Bash", subject: "rg -n requestMode apps/web" },
          tools: [
            {
              id: "n1",
              label: "Read",
              summary: "apps/web/src/ui/chat-thread.tsx · 212 lines",
              status: "done",
            },
            {
              id: "n2",
              label: "Running",
              command: "rg -n requestMode apps/web",
              summary: "",
              status: "running",
            },
          ],
        },
      },
    ]);
  });

  test("shows a finished subagent's count, time and report in its place", () => {
    const done = {
      id: "r0",
      kind: "tool_result" as const,
      toolUseId: "p1",
      status: "done" as const,
      text: "Board and code match.",
      lineCount: 1,
      toolCount: 6,
      durationMs: 72_000,
    };
    const chat = toChatEntries([
      { id: "u1", kind: "user", text: "Audit it" },
      agent,
      ...nested,
      done,
      { id: "a1", kind: "assistant", text: "All good." },
    ]);
    expect(chat[1]).toMatchObject({
      kind: "subagent",
      agent: {
        meta: "6 tools · 1 m 12 s",
        status: "done",
        result: "Board and code match.",
        // The subagent finished, so a call it never got a result for did not finish either.
        tools: [{ status: "done" }, { status: "interrupted", summary: "Interrupted" }],
      },
    });
    expect(chat[1]).not.toHaveProperty("agent.activity");
  });

  test("keeps a background subagent running past its turn, then links it to the notice with its result", () => {
    const launched = {
      id: "r0",
      kind: "tool_result" as const,
      toolUseId: "p1",
      status: "done" as const,
      text: "",
      lineCount: 0,
      background: true,
    };
    const before = toChatEntries([
      agent,
      launched,
      { id: "a1", kind: "assistant", text: "Meanwhile…" },
    ]);
    expect(before[0]).toMatchObject({
      kind: "subagent",
      agent: { status: "running", meta: "Background · 0 tools", background: true },
    });
    const notice = {
      id: "f1",
      kind: "notice" as const,
      text: 'Agent "Check ChatThread against its board" finished',
      tone: "done" as const,
      toolUseId: "p1",
      result: "Board and code match.",
      toolCount: 6,
      durationMs: 72_000,
      at: at(48),
    };
    const after = toChatEntries([
      agent,
      launched,
      { id: "a1", kind: "assistant", text: "Meanwhile…" },
      notice,
    ]);
    expect(after[0]).toMatchObject({
      kind: "subagent",
      agent: {
        status: "done",
        meta: "Background · 6 tools · 1 m 12 s",
        toolCount: 6,
        durationMs: 72_000,
        finished: { time: "12:48", notice: "f1" },
        result: "Board and code match.",
      },
    });
    expect(after[2]).toEqual({
      kind: "notice",
      id: "f1",
      text: "Review finished",
      detail: "in the background, 1 m 12 s",
      preview: "Board and code match.",
      tone: "done",
      time: "12:48",
    });
  });
});

describe("toChatEntries plan", () => {
  const plan = (id: string, replace: boolean, tasks: object[]) =>
    ({ id, kind: "plan", replace, tasks }) as const;
  const call = (id: string) =>
    ({
      id,
      kind: "tool_call",
      toolUseId: `t-${id}`,
      tool: "command",
      name: "Bash",
      text: "ls",
    }) as const;
  const steps = [
    { id: "u1", kind: "user", text: "fix it" },
    plan("p1", false, [{ key: "1", text: "Read the code", status: "pending" }]),
    call("c1"),
    plan("p2", false, [{ key: "2", text: "Write the fix", status: "pending" }]),
    plan("p3", false, [{ key: "1", status: "completed" }]),
    call("c2"),
    plan("p4", false, [{ key: "2", status: "in_progress" }]),
  ] as const;

  test("a running turn ends with its plan and the task in progress; plan changes split no tool block", () => {
    const chat = toChatEntries([...steps], { live: true });
    expect(chat.map((entry) => entry.kind)).toEqual(["user", "tools", "plan"]);
    expect(chat[1]?.kind === "tools" && chat[1].tools).toHaveLength(2);
    expect(chat[2]).toEqual({
      kind: "plan",
      id: "plan-p1",
      label: "Tasks 1/2",
      running: true,
      current: "Write the fix",
      tasks: [
        { key: "1", text: "Read the code", status: "completed" },
        { key: "2", text: "Write the fix", status: "in_progress" },
      ],
    });
  });

  test("a finished turn shows its plan between its steps and the answer", () => {
    const chat = toChatEntries([...steps, { id: "a1", kind: "assistant", text: "Done." }]);
    expect(chat.map((entry) => entry.kind)).toEqual(["user", "tools", "plan", "markdown"]);
    expect(chat[2]).toMatchObject({ id: "plan-p1", label: "Completed 1 of 2 tasks" });
    expect(chat[2]).not.toHaveProperty("current");
    expect(chat[2]).not.toHaveProperty("running");
  });

  test("carries the plan into later turns, names a task it never saw created, and clears it for a new conversation", () => {
    const chat = toChatEntries([
      ...steps,
      { id: "a1", kind: "assistant", text: "Done." },
      { id: "u2", kind: "user", text: "go on" },
      plan("p5", false, [
        { key: "2", status: "completed" },
        { key: "9", status: "completed" },
      ]),
      { id: "a2", kind: "assistant", text: "All done." },
      { id: "n1", kind: "new_conversation", text: "" },
      { id: "u3", kind: "user", text: "new work" },
      plan("p6", true, []),
      { id: "a3", kind: "assistant", text: "Nothing to plan." },
    ]);
    const plans = chat.filter((entry) => entry.kind === "plan");
    expect(plans).toHaveLength(2);
    expect(plans[1]).toMatchObject({ label: "Completed 3 tasks" });
    expect(plans[1]?.kind === "plan" && plans[1].tasks.at(-1)).toEqual({
      key: "9",
      text: "Task #9",
      status: "completed",
    });
  });
});

describe("toChatEntries changes", () => {
  const edit = (id: string, file: string, parent?: string) =>
    ({
      id,
      kind: "tool_call",
      toolUseId: `t-${id}`,
      tool: "edit",
      name: "Edit",
      text: file.replace("/repo/", ""),
      file,
      ...(parent && { parent }),
    }) as const;
  const result = (id: string, status: "done" | "failed", added: number, removed: number) =>
    ({
      id: `r-${id}`,
      kind: "tool_result",
      toolUseId: `t-${id}`,
      status,
      text: "",
      added,
      removed,
    }) as const;

  test("a finished turn ends with the files it changed, summed per file, its subagents' edits included", () => {
    const chat = toChatEntries([
      { id: "u1", kind: "user", text: "fix it" },
      edit("e1", "/repo/src/a.ts"),
      result("e1", "done", 3, 1),
      edit("e2", "/repo/src/a.ts"),
      result("e2", "done", 2, 0),
      edit("e3", "/repo/src/b.ts"),
      result("e3", "failed", 9, 9),
      {
        id: "s1",
        kind: "tool_call",
        toolUseId: "t-s1",
        tool: "agent",
        name: "Agent",
        text: "Tidy b",
        agentType: "general-purpose",
      },
      edit("e4", "/repo/src/b.ts", "t-s1"),
      result("e4", "done", 1, 4),
      { id: "r-s1", kind: "tool_result", toolUseId: "t-s1", status: "done", text: "done" },
      { id: "a1", kind: "assistant", text: "Fixed." },
    ]);
    expect(chat.at(-1)).toEqual({
      kind: "changes",
      id: "changes-e1",
      // The conversation's latest turn offers Undo (decision 0150).
      undo: true,
      files: [
        { path: "src/a.ts", added: 5, removed: 1, open: { file: "/repo/src/a.ts", diff: true } },
        { path: "src/b.ts", added: 1, removed: 4, open: { file: "/repo/src/b.ts", diff: true } },
      ],
      added: 6,
      removed: 5,
    });
  });

  test("a finished turn's edits stay in their run, and only the latest turn's card offers Undo", () => {
    const first = [
      { id: "u1", kind: "user", text: "fix it" },
      { id: "c1", kind: "tool_call", toolUseId: "t-c1", tool: "command", name: "Bash", text: "ls" },
      { id: "r-c1", kind: "tool_result", toolUseId: "t-c1", status: "done", text: "a.ts" },
      edit("e1", "/repo/src/a.ts"),
      result("e1", "done", 3, 1),
      edit("e2", "/repo/src/b.ts"),
      result("e2", "failed", 0, 0),
      { id: "a1", kind: "assistant", text: "Fixed." },
    ] as const;
    const chat = toChatEntries([...first]);
    expect(chat.map((entry) => `${entry.kind}:${entry.id}`)).toEqual([
      "user:u1",
      "tools:c1",
      "markdown:a1",
      "changes:changes-e1",
    ]);
    expect(chat[1]?.kind === "tools" && chat[1].tools.map((tool) => tool.status)).toEqual([
      "done",
      "done",
      "failed",
    ]);
    const later = toChatEntries([
      ...first,
      { id: "u2", kind: "user", text: "and b" },
      edit("e3", "/repo/src/b.ts"),
      result("e3", "done", 1, 0),
      { id: "a2", kind: "assistant", text: "Done." },
    ]);
    const cards = later.filter((entry) => entry.kind === "changes");
    expect(cards.map((card) => "undo" in card && card.undo)).toEqual([false, true]);
  });

  test("a running turn, or one whose edits all failed, has no changes row", () => {
    const steps = [
      { id: "u1", kind: "user", text: "fix it" },
      edit("e1", "/repo/src/a.ts"),
      result("e1", "failed", 0, 0),
    ] as const;
    expect(toChatEntries([...steps]).some((entry) => entry.kind === "changes")).toBe(false);
    expect(
      toChatEntries([...steps, edit("e2", "/repo/src/a.ts"), result("e2", "done", 1, 0)], {
        live: true,
      }).some((entry) => entry.kind === "changes"),
    ).toBe(false);
  });
});

describe("chatStep", () => {
  const call = (id: string, fields: Record<string, unknown>) =>
    ({ id, kind: "tool_call", toolUseId: `t-${id}`, name: "Bash", text: "", ...fields }) as never;
  const user = { id: "u1", kind: "user", text: "go" } as const;

  test("names the one call in flight: a command by its description, others by verb and target", () => {
    expect(
      chatStep([
        user,
        call("c1", { tool: "command", text: "pnpm check", description: "Run the full gate" }),
      ]),
    ).toBe("Run the full gate");
    expect(chatStep([user, call("c1", { tool: "command", text: "pnpm check\n--force" })])).toBe(
      "Running pnpm check",
    );
    expect(chatStep([user, call("c1", { tool: "file", text: "src/ui/request-card.tsx" })])).toBe(
      "Reading request-card.tsx",
    );
    expect(
      chatStep([user, call("c1", { tool: "edit", file: "/repo/src/ui/request-card.tsx" })]),
    ).toBe("Editing request-card.tsx");
    expect(chatStep([user, call("c1", { tool: "search", text: "status-attention" })])).toBe(
      'Searching for "status-attention"',
    );
    expect(chatStep([user, call("c1", { tool: "agent", text: "Review the diff" })])).toBe(
      "Review the diff",
    );
  });

  test("with several calls in flight names the latest; with none, or a plan, Thinking (decision 0120)", () => {
    const plan = {
      id: "p1",
      kind: "plan",
      replace: true,
      tasks: [
        { key: "1", text: "Run pnpm check", active: "Running pnpm check", status: "in_progress" },
      ],
    } as const;
    const two = [
      call("c1", { tool: "file", text: "a.ts" }),
      call("c2", { tool: "file", text: "b.ts" }),
    ];
    expect(chatStep([user, ...two])).toBe("Reading b.ts");
    expect(chatStep([user, plan])).toBe("Thinking");
    // A call that finished, or one from an earlier round, is not in flight.
    expect(
      chatStep([
        call("c0", { tool: "file", text: "old.ts" }),
        user,
        call("c1", { tool: "file", text: "a.ts" }),
        { id: "r1", kind: "tool_result", toolUseId: "t-c1", status: "done", text: "" },
      ]),
    ).toBe("Thinking");
  });
});
