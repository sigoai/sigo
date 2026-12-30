import type { ChatDetail, ChatLimits, ChatPhase, ChatRow, ChatView } from "../chat-state.ts";
import { LINE, STEP, WORK } from "../chat-state.ts";
import { DONE, PANELS, REQUESTS } from "./chat-asks.ts";
import {
  agent,
  detail,
  file,
  item,
  line,
  notice,
  PHASE,
  ran,
  reply,
  single,
  status,
  step,
  steps,
  view,
  you,
} from "./chat-samples.ts";

/** What a board shows, as the computer would send it. */
export interface ChatScene {
  readonly rows: readonly ChatRow[];
  readonly view: ChatView;
  readonly details?: Readonly<Record<string, ChatDetail>>;
}

const MINUTE = 60_000;

const TALK: readonly ChatRow[] = [
  you("u1", "Wrap up SIGO-13: merge what is left, run check, then tick acceptance."),
  reply(
    "a1",
    "SIGO-22 is merged into `feat/sigo-13` as `5a993123`. Now the reviews and the full check.",
  ),
  steps("w1", "Read 7 files, ran 6 commands"),
  reply("a2", "All four sub-tickets are merged and check passes."),
];
const BUSY: readonly ChatRow[] = [
  ...TALK.slice(0, 3),
  reply("a2", "Both reviews found nothing that blocks the merge. I am running the full check now."),
];

const live = (phase: ChatPhase, extra?: Parameters<typeof status>[1]) => view(status(phase, extra));

/** One state of `ChatThread`. Those that follow from an action are in `ChatPane.test.tsx`. */
export function threadScene(state: string, now: number): ChatScene {
  const working = PHASE.working("Running pnpm check", now - MINUTE);
  const tasks = {
    line: "2 of 4 done",
    now: "Running the full check",
    tasks: [
      item("t1", "Merge SIGO-19 to SIGO-22", WORK.done),
      item("t2", "Review the code and the spec", WORK.done),
      item("t3", "Run the full check", WORK.running, now - MINUTE),
      item("t4", "Tick acceptance in SIGO-13"),
    ],
  };
  if (state in REQUESTS) {
    const asked = REQUESTS[state as keyof typeof REQUESTS];
    return { rows: TALK, view: live(PHASE.asking(asked)) };
  }
  if (state in PANELS && state !== "whole") {
    return { rows: TALK, view: live(PHASE.panel(PANELS[state as keyof typeof PANELS])) };
  }
  switch (state) {
    case "answeredElsewhere": {
      const answered = {
        requestId: "ask-0",
        question: DONE,
        answer: "Mark as unverified",
        device: "iPhone",
        at: now,
      };
      return { rows: TALK, view: live(PHASE.working("", now), { answered }) };
    }
    case "next":
    case "last":
      return {
        rows: TALK,
        view: { ...live(PHASE.working("Updating the ticket", now - 4000)), answeredHere: "ask-1" },
      };
    case "working":
    case "plan":
      return { rows: BUSY, view: live(working, { tasks }) };
    case "agents": {
      const items = [
        item("b1", "Explore: which screens have no Android test", WORK.running, now - 2 * MINUTE),
        item("b2", "Review: read the pairing page again", WORK.failed),
      ];
      const background = { line: "2 agents in the background", items };
      return { rows: BUSY, view: live(working, { tasks, background }) };
    }
    case "queued": {
      const queued = [{ id: "m1", text: "Also run the tests on Android." }];
      return { rows: BUSY, view: live(working, { tasks, queued }) };
    }
    case "result": {
      const files = [
        file("packages/keymap/src/keymap.ts", 4, 2),
        file("packages/keymap/src/keymap.test.ts", 34, 10),
      ];
      const end = { at: now, durationMs: 252_000, files };
      return {
        rows: [
          ...TALK.slice(0, 3),
          reply("a2", "Two wrong shortcuts are fixed. Check passes.", end),
        ],
        view: live(PHASE.idle()),
      };
    }
    case "sent":
      return {
        rows: [],
        view: {
          ...live(PHASE.notStarted),
          sent: [{ id: "s1", text: "Fix the failing check", images: [], at: now }],
        },
      };
    case "loading":
      return { rows: [], view: view(null, { connection: "waiting" }) };
    case "notStarted":
      return { rows: [], view: live(PHASE.notStarted) };
    case "unavailable":
      return {
        rows: [],
        view: live(
          PHASE.unavailable(
            "This version of Claude Code is newer than Sigo knows. You can answer and write here as always.",
            PANELS.whole,
          ),
        ),
      };
    case "error":
      return { rows: [], view: view(null, { connection: "failed" }) };
    default:
      return { rows: TALK, view: live(PHASE.idle()) };
  }
}

const OUTPUT = [
  line("RUN  v3.2.4 ~/code/sigo", 0, LINE.quiet),
  line(" PASS chat-words.test.ts (6 tests)"),
  line(" PASS completions.test.ts (4 tests)"),
];
const DIFF = [
  line("@@ -10,3 +10,3 @@", 0, LINE.head),
  line("export const KEYS = {", 10),
  line('  splitLeft: "mod+d",', 11, LINE.removed),
  line('  splitLeft: "mod+shift+d",', 11, LINE.added),
];
const STEPS = {
  command: { kind: STEP.command, verb: "Ran", subject: "pnpm check", durationMs: 72_000 },
  file: { kind: STEP.file, verb: "Read", subject: "keymap.ts", note: "120 lines" },
  edit: { kind: STEP.edit, verb: "Edited", subject: "keymap.ts", added: 1, removed: 1 },
  search: { kind: STEP.search, verb: "Searched", subject: "splitLeft", note: "9 matches" },
  thinking: { kind: STEP.thinking, verb: "Thought for 8s" },
  other: { kind: STEP.other, verb: "Used", subject: "linear: get issue" },
} as const;
const OPENED: Readonly<Record<string, ChatDetail>> = {
  command: detail({ lines: OUTPUT, foot: "Exit 0" }),
  file: detail({ lines: [line("export const KEYS = {", 10)], file: "/Users/ada/sigo/keymap.ts" }),
  edit: detail({ lines: DIFF, file: "/Users/ada/sigo/keymap.ts", diff: true }),
  search: detail({ lines: [line("keymap.ts:11"), line("menu.ts:40")], foot: "9 matches" }),
  thinking: detail({ text: "The keymap and the menu differ, so one of them is wrong." }),
  other: detail({ lines: [line("SIGO-13: Wrap up")] }),
};

/** One state of `ChatToolRow`: a step, or several under one line. */
export function toolScene(kind: string, state: string): ChatScene {
  const running = state === "running";
  const problem = { failed: "Exit 1", interrupted: "Stopped" }[state] ?? "";
  const work = { running: WORK.running, failed: WORK.failed, interrupted: WORK.stopped }[state];
  const idle = view(status(running ? PHASE.working("", 0) : PHASE.idle()));
  const one = (id: string, name: keyof typeof STEPS) =>
    step(id, {
      ...STEPS[name],
      ...(running && { verb: "Running" }),
      state: work ?? WORK.done,
      problem,
    });
  if (kind === "group") {
    return {
      rows: [steps("step", "Read 3 files, ran 2 commands", "1 failed")],
      view: idle,
      details: { step: detail({ steps: [one("g1", "file"), one("g2", "command")] }) },
    };
  }
  const name = kind in STEPS ? (kind as keyof typeof STEPS) : "command";
  return {
    rows: [single("row", one("step", name))],
    view: idle,
    details: { step: OPENED[name] ?? detail({}) },
  };
}

const MARKDOWN = [
  "The build is green again. Two things changed:",
  "- `keymap.ts` has the right shortcut",
  "- the docs say the same",
  "",
  "```ts",
  'export const KEYS = { splitLeft: "mod+shift+d" };',
  "```",
].join("\n");

const FILES = [
  "The list is in `/Users/demo/code/sigo/docs/terminal/shortcuts-by-platform.md`. Send it together with `shortcuts.png` from the same folder.",
  "The app reads its own from `apps/desktop/src/menus.ts:42`, where split left is `cmd+d` now.",
].join("\n\n");

/** One state of `ChatBlocks`. */
export function blockScene(block: string): ChatScene {
  const idle = view(status(PHASE.idle()));
  switch (block) {
    // The menu of a file is a native one, so only the text is drawn.
    case "files":
    case "files-remote":
      return {
        rows: [you("u1", "Where is the list of shortcuts?"), reply("a1", FILES)],
        view: idle,
      };
    case "attachments":
      return {
        rows: [you("u1", "The menu is cut off here.", ["/tmp/shot-1.png", "/tmp/shot-2.png"])],
        view: idle,
      };
    case "notices":
      return {
        rows: [
          ran("u1", "/context"),
          notice("n1", "New conversation", "divider"),
          notice("n2", "Remote control is on", "plain", "claude.ai/code"),
          notice("n3", "The model is overloaded. Try again in a minute.", "failed"),
        ],
        view: idle,
        details: { u1: detail({ lines: [line("claude-opus-5-6 · 84k of 200k tokens (42%)")] }) },
      };
    case "agents":
      return {
        rows: [
          agent("g1", {
            name: "Explore",
            task: "Which screens have no Android test",
            line: "Reading pairing-page.tsx",
            state: WORK.running,
          }),
          agent("g2", { name: "Review", task: "Read the pairing page again", line: "2m 10s" }),
        ],
        view: idle,
      };
    case "turn":
      return threadScene("result", 0);
    default:
      return { rows: [reply("a1", MARKDOWN)], view: idle };
  }
}

const window = (
  name: string,
  usedPercent: number | null,
  resetsAt: number,
  paidCredits = false,
) => ({
  name,
  usedPercent,
  resetsAt,
  paidCredits,
});

/** One state of `ChatLimits`. */
export function limitsOf(reading: string, now: number): ChatLimits {
  const hours = now + 160 * MINUTE;
  const week = now + 68 * 60 * MINUTE;
  const yesterday = now - 24 * 60 * MINUTE;
  const windows = {
    near: [window("5 hours", 34, hours), window("This week", 82, week)],
    used: [window("5 hours", 12, hours), window("This week", 100, week)],
    credits: [window("This week", 100, week, true)],
    startedAgain: [window("5 hours", null, now - 40 * MINUTE), window("This week", 16, week)],
    old: [window("5 hours", null, yesterday), window("This week", 16, week)],
  }[reading] ?? [window("5 hours", 28, hours), window("This week", 16, week)];
  const groups =
    reading === "groups"
      ? [
          {
            name: "Gemini models",
            windows: [window("5 hours", 8, hours), window("This week", 21, week)],
          },
          {
            name: "Claude and GPT models",
            windows: [window("5 hours", 0, hours), window("This week", 4, week)],
          },
        ]
      : [{ name: "", windows }];
  const usedPercent = Math.max(
    ...groups.flatMap((group) => group.windows).map((one) => one.usedPercent ?? 0),
  );
  const words = {
    near: "82% of this week used",
    used: "This week is used up",
    credits: "On paid credits",
  }[reading];
  return {
    groups,
    reportedAt: reading === "old" ? yesterday : now - 2 * MINUTE,
    fromAnother: reading === "old",
    line: words ?? `${usedPercent}%`,
    usedPercent,
    usedUp: reading === "used",
    own: reading !== "old",
  };
}

export function limitsScene(reading: string, now: number): ChatScene {
  return {
    rows: TALK,
    view: view(status(PHASE.idle(), { limits: limitsOf(reading, now) })),
  };
}
