import { type App, expect, test } from "nsh/test";

import { DECISION_NOT_CONFIRMED } from "../inbox/operation-approval.ts";
import {
  makeFixtureApproval,
  makeFixtureInboxEntry,
  makeFixtureSidebarInbox,
} from "../shell/fixture-snapshots.ts";
import { LINE, STEP, WORK } from "./chat-state.ts";
import { PANELS, REQUESTS } from "./fixtures/chat-asks.ts";
import {
  detail,
  file,
  item,
  line,
  options,
  panel,
  PHASE,
  reply,
  request,
  status,
  step,
  steps,
  view,
} from "./fixtures/chat-samples.ts";
import { FIELD, IDLE, NOW, openChat, SEND, TALK } from "./fixtures/open-chat.ts";

/** Longer than a question must be in front before a key counts (rule A6). */
const READ = 700;
const WORKING = view(status(PHASE.working("Running pnpm check", NOW - 65_000)));
const asking = (name: keyof typeof REQUESTS) => view(status(PHASE.asking(REQUESTS[name])));

/** Waits until the pane opened what starts with `text`. */
const opened = (app: App, text: string) =>
  app.waitUntil(() => app.texts().some((shown) => shown.startsWith(text)));
/** A press outside the field: number keys answer only while nothing is being written. */
const leaveField = (app: App) => app.press("text:Go on");

test("the words of the computer are drawn as they come, and the time counts here", async () => {
  const { app } = await openChat([{ view: WORKING }]);
  await app.waitFor("Looking at it now");
  expect(app.shows("Fix the build")).toBe(true);
  expect(app.shows("Running pnpm check")).toBe(true);
  expect(app.shows("1m")).toBe(true);
  await app.wait(60_000);
  expect(app.shows("2m")).toBe(true);
});

test("a message goes out, and one that did not go in comes back with the reason", async () => {
  let refusal: unknown = { code: "stale", text: "MacBook Pro is offline.", draft: "" };
  const { app, done } = await openChat([{}], { send: () => refusal });
  await app.type(FIELD, "run the tests");
  await app.press(SEND);
  await app.waitFor("MacBook Pro is offline.");
  expect(app.value(FIELD)).toBe("run the tests");

  refusal = null;
  await app.press(SEND);
  await app.waitUntil(() => app.value(FIELD) === "");
  expect(app.shows("MacBook Pro is offline.")).toBe(false);
  expect(done()).toEqual([
    ["send", "run the tests", [], false],
    ["send", "run the tests", [], false],
  ]);
});

test("unsent text in the terminal is sent over, or taken into the field", async () => {
  const draft = { code: "draft", text: "", draft: "also run the tests on Android" };
  let refusal: unknown = draft;
  const { app, done } = await openChat([{}], { send: () => refusal });
  await app.type(FIELD, "update the changelog");
  await app.press(SEND);
  await app.waitFor("The terminal has text that was not sent");
  expect(app.shows("“also run the tests on Android”")).toBe(true);
  expect(app.value(FIELD)).toBe("update the changelog");

  await app.press("Edit that text");
  expect(app.shows("id:chat-problem")).toBe(false);
  expect(app.value(FIELD)).toBe("also run the tests on Android\nupdate the changelog");
  await app.press(SEND);
  await app.waitFor("The terminal has text that was not sent");
  refusal = null;
  await app.press("Send mine instead");
  await app.waitUntil(() => app.value(FIELD) === "");
  expect(done().map((call) => call.at(-1))).toEqual([false, true, true]);
});

test("Stop says what went wrong next to the field", async () => {
  const { app, done } = await openChat([{ view: WORKING }], {
    stop: () => Promise.reject(new Error("the app is closing")),
  });
  await app.press("Stop Claude Code");
  await app.waitFor("That did not work. Try again.");
  await app.keyboard.press("Escape");
  expect(done()).toEqual([["stop"], ["stop"]]);
});

test("a picked option leaves at once, and comes back when it did not go in", async () => {
  let refusal: unknown = { code: "stale", text: "The question is no longer open.", draft: "" };
  const { app, done } = await openChat([{ view: asking("options") }], { answer: () => refusal });
  await app.press("Wait for Android");
  await app.waitFor("The question is no longer open.");
  expect(app.shows("Mark as unverified")).toBe(true);

  refusal = null;
  await app.press("Wait for Android");
  await app.waitUntil(() => !app.shows("id:chat-request-card"));
  const answer = [{ questionId: "q1", optionIds: ["o2"], text: "" }];
  expect(done()).toEqual([
    ["answer", "ask-1", answer],
    ["answer", "ask-1", answer],
  ]);
});

test("a number key answers once the question was there to read", async () => {
  const { app, done } = await openChat([{}, { view: asking("options") }]);
  await leaveField(app);
  await app.waitFor("id:chat-request-card");
  await app.keyboard.press("2");
  expect(done()).toEqual([]);
  await app.wait(READ);
  await app.keyboard.press("2");
  await app.waitUntil(() => done().length === 1);
  expect(done()[0]?.[2]).toEqual([{ questionId: "q1", optionIds: ["o2"], text: "" }]);
});

test("a number that is typed answers nothing, and the words answer instead", async () => {
  const { app, done } = await openChat([{ view: asking("options") }]);
  await app.wait(READ);
  await app.type(FIELD, "1 is fine");
  expect(app.shows("id:chat-request-card")).toBe(true);
  await app.submit(FIELD);
  await app.waitUntil(() => !app.shows("id:chat-request-card"));
  expect(done()).toEqual([
    ["answer", "ask-1", [{ questionId: "q1", optionIds: [], text: "1 is fine" }]],
  ]);
  expect(app.value(FIELD)).toBe("");
});

test("options keep their numbers and their place while the numbers do not work", async () => {
  const { app } = await openChat([{ view: asking("longPermission") }]);
  await app.waitFor("Yes, proceed");
  await leaveField(app);
  await app.waitFor("label:Yes, proceed, key 1");
  const left = app.layout("text:Yes, proceed")?.x;
  await app.type(FIELD, "x");
  await app.waitUntil(() => !app.shows("label:Yes, proceed, key 1"));
  expect(app.shows("text:1")).toBe(true);
  expect(app.layout("text:Yes, proceed")?.x).toBe(left);
});

test("the numbers of a question work in a chat that opened before it was read", async () => {
  const loading = { rows: [], view: view(null, { connection: "waiting" }) };
  const { app, done } = await openChat([loading, { view: asking("options") }]);
  await app.wait(READ);
  await app.keyboard.press("cmd+shift+g");
  await app.waitFor("label:Mark as unverified, key 1");
  await app.wait(READ);
  await app.keyboard.press("2");
  await app.waitUntil(() => done().length === 1);
  expect(app.value(FIELD)).toBe("");
});

test("a question leaves the keyboard to words that were typed while the chat opened", async () => {
  const loading = { rows: [], view: view(null, { connection: "waiting" }) };
  const { app, done } = await openChat([loading, { view: asking("options") }]);
  await app.type(FIELD, "x");
  await app.keyboard.press("cmd+shift+g");
  await app.waitFor("id:chat-request-card");
  await app.wait(READ);
  await app.keyboard.press("2");
  expect(done()).toEqual([]);
  expect(app.shows("label:Mark as unverified, key 1")).toBe(false);
});

test("questions come one by one, go back, and are answered together", async () => {
  const { app, done } = await openChat([{ view: asking("several") }]);
  expect(app.shows("Question 1 of 2")).toBe(true);
  await app.press("Release");
  await app.waitFor("Which phone should I use?");
  await app.press("Question 2 of 2. Back to question 1");
  await app.press("Debug");
  await app.press("Pixel 9");
  await app.waitUntil(() => done().length === 1);
  expect(done()).toEqual([
    [
      "answer",
      "ask-1",
      [
        { questionId: "q1", optionIds: ["o1"], text: "" },
        { questionId: "q2", optionIds: ["o1"], text: "" },
      ],
    ],
  ]);
});

test("several answers are ticked and leave with Send, which counts them", async () => {
  const { app, done } = await openChat([{ view: asking("many") }]);
  await app.press("Watching a terminal");
  await app.press("Taking control of it");
  await app.waitFor("Send 2");
  await app.wait(READ);
  await app.press("Send 2 answers");
  await app.waitUntil(() => done().length === 1);
  expect(done()[0]?.[2]).toEqual([{ questionId: "q1", optionIds: ["o1", "o2"], text: "" }]);
});

test("an answer from another device says where and what, and one from here says nothing", async () => {
  const answered = {
    requestId: "ask-1",
    question: "Allow cargo test?",
    answer: "Yes",
    device: "iPhone",
    at: NOW,
  };
  const busy = view(status(PHASE.working("", NOW), { answered }));
  const { app } = await openChat([{ view: busy }, { view: { ...busy, answeredHere: "ask-1" } }]);
  expect(app.shows("Answered on iPhone")).toBe(true);
  expect(app.shows("Yes")).toBe(true);
  await app.press("Go on");
  expect(app.shows("Answered on iPhone")).toBe(false);
});

test("a long screen of the agent opens at its end, where it asks", async () => {
  const lines = Array.from({ length: 40 }, (_, at) => `line ${at}`);
  const { app } = await openChat([
    { view: view(status(PHASE.panel(panel([...lines, "Send input?"])))) },
  ]);
  await app.waitFor("Send input?");
  const box = app.layout("chat-panel-screen");
  const end = app.layout("text:Send input?");
  if (!box || !end) throw new Error("the screen is not laid out");
  expect(end.y).toBeGreaterThan(box.y);
  expect(end.y + end.height <= box.y + box.height).toBe(true);
});

test("a message stands above the work it began, and one sent during it below", async () => {
  const message = (id: string, at: number) => ({ id, text: `message ${id}`, images: [], at });
  const sent = [message("s1", NOW - 66_000), message("s2", NOW - 1000)];
  const { app } = await openChat([{ view: { ...WORKING, sent } }]);
  await app.waitFor("message s2");
  const top = (selector: string) => app.layout(selector)?.y ?? Number.NaN;
  expect(top("chat-sent-s1")).toBeLessThan(top("chat-now"));
  expect(top("chat-now")).toBeLessThan(top("chat-sent-s2"));
});

test("the agent's own screen takes its keys and the words that are typed", async () => {
  const { app, done } = await openChat([{ view: view(status(PHASE.panel(PANELS.menu))) }]);
  await app.waitFor("Select model");
  expect(app.accessibility(FIELD)?.label).toBe("Type into this screen");
  await app.press("Save, key enter");
  await app.press("Down");
  await app.wait(READ);
  await app.type(FIELD, "opus");
  await app.press(SEND);
  await app.waitUntil(() => app.value(FIELD) === "");
  // The empty field hands the named keys on.
  await app.keyboard.press("Escape");
  await app.waitUntil(() => done().length === 4);
  expect(done()).toEqual([
    ["pressKey", "panel-1", "enter"],
    ["pressKey", "panel-1", "down"],
    ["pressText", "panel-1", "opus"],
    ["pressKey", "panel-1", "esc"],
  ]);
});

test("a password is hidden, and is not kept when it did not go in", async () => {
  const { app, done } = await openChat([{ view: view(status(PHASE.panel(PANELS.password))) }], {
    pressText: () => ({ code: "stale", text: "MacBook Pro is offline.", draft: "" }),
  });
  await app.waitFor("id:chat-composer-secret");
  await app.wait(READ);
  await app.type("id:chat-composer-secret", "example");
  await app.press(SEND);
  await app.waitFor("MacBook Pro is offline.");
  expect(app.value("id:chat-composer-secret")).toBe("");
  expect(done()).toEqual([["pressText", "panel-1", "example"]]);
});

test("a chat Sigo cannot read shows the terminal in place of the messages", async () => {
  const words = "This version of Claude Code is newer than Sigo knows.";
  const { app } = await openChat([
    { rows: [], view: view(status(PHASE.unavailable(words, PANELS.whole))) },
    { rows: [], view: view(status(PHASE.unavailable(words))) },
  ]);
  await app.waitFor("Shown as in the terminal");
  expect(app.shows(words)).toBe(true);
  expect(app.shows(FIELD)).toBe(true);
  await app.press("Go on");
  expect(app.shows("Shown as in the terminal")).toBe(false);
  expect(app.shows(words)).toBe(true);
  expect(app.shows(FIELD)).toBe(false);
});

test("a line of work opens to its steps, a step to what it did, and a change to its file", async () => {
  const edited = step("s1", {
    kind: STEP.edit,
    verb: "Edited",
    subject: "keymap.ts",
    added: 1,
    removed: 1,
  });
  const lines = [
    line("@@ -11,1 +11,1 @@", 0, LINE.head),
    line("old", 11, LINE.removed),
    line("new", 11, LINE.added),
  ];
  const told: Record<string, unknown> = {
    w1: detail({ steps: [edited, step("s2", { subject: "pnpm check", problem: "Exit 1" })] }),
    s1: detail({ lines, diff: true, file: "/sigo/keymap.ts" }),
  };
  const { app, calls } = await openChat(
    [{ rows: [steps("w1", "Edited 1 file, ran 1 command", "1 failed")] }],
    { readDetail: (id) => told[String(id)] },
  );
  await app.waitFor("Edited 1 file, ran 1 command");
  expect(calls).toEqual([]);
  await app.press("Edited 1 file, ran 1 command");
  await app.waitFor("Exit 1");
  await app.press("id:chat-step-s1");
  await app.waitFor("new");
  expect(calls).toEqual([
    ["readDetail", "w1"],
    ["readDetail", "s1"],
  ]);
  await app.press("Open changes");
  await opened(app, "Opened /sigo/keymap.ts with --- a/sigo/keymap.ts");
});

test("the tasks and the work in the background open one at a time", async () => {
  const both = view(
    status(PHASE.working("", NOW), {
      tasks: {
        line: "1 of 2 done",
        now: "Running the full check",
        tasks: [
          item("t1", "Merge", WORK.done),
          item("t2", "Run the full check", WORK.running, NOW),
        ],
      },
      background: {
        line: "1 agent in the background",
        items: [item("b1", "Explore", WORK.running, NOW - 125_000)],
      },
    }),
  );
  const { app, calls } = await openChat([{ view: both }]);
  expect(app.shows("Running the full check")).toBe(true);
  expect(app.shows("1 of 2")).toBe(true);
  expect(app.shows("Plan")).toBe(false);
  await app.press("id:chat-tasks");
  await app.waitFor("Merge");
  expect(app.shows("Plan")).toBe(true);
  await app.press("id:chat-background");
  await app.waitFor("Explore");
  expect(app.shows("Merge")).toBe(false);
  expect(app.shows("2m")).toBe(true);
  await app.press("id:chat-background-b1");
  await app.waitFor("No output");
  expect(calls).toEqual([["readDetail", "b1"]]);
});

test("a finished turn with changes offers what to do with it, in words", async () => {
  const end = { at: NOW, durationMs: 252_000, files: [file("src/keymap.ts", 4, 2)] };
  const { app, done } = await openChat([{ rows: [TALK[0]!, reply("a1", "Fixed.", end)] }]);
  await app.waitFor("Open a pull request");
  await app.press("Explain it to me");
  await app.press("View changes");
  await app.waitFor("Changes");
  await app.press("Undo");
  expect(done()).toEqual([
    ["send", "Explain it to me", [], false],
    [
      "send",
      "Undo the changes you made to this file in your last turn and restore them to their previous state:\n- src/keymap.ts",
      [],
      false,
    ],
  ]);
  await app.press("keymap.ts");
  await opened(app, "Opened /Users/ada/sigo/src/keymap.ts with patch of src/keymap.ts");
});

test("after an answer here comes the next one that waits", async () => {
  const inbox = makeFixtureSidebarInbox({
    entries: [makeFixtureInboxEntry({ terminalId: "t2", title: "Iris" })],
  });
  const { app } = await openChat([{ view: { ...WORKING, answeredHere: "ask-1" } }], {}, inbox);
  await app.waitFor("Next: Iris");
  await app.press("id:chat-next-waiting");
  await app.waitFor("Next one");
  await app.type(FIELD, "and the docs");
  await app.press(SEND);
  await app.waitUntil(() => !app.shows("Next: Iris"));
});

test("a new chat offers ideas, and one goes into the field", async () => {
  const { app } = await openChat([{ rows: [], view: view(status(PHASE.notStarted)) }]);
  await app.waitFor("What should we work on?");
  expect(app.shows("Claude Code is ready in sigo.")).toBe(true);
  // The agent's own example stands in the empty field; it is no suggestion to take.
  expect(app.shows('text:Try "fix lint errors"')).toBe(true);
  expect(app.accessibility(FIELD)?.label).toBe("Message Claude Code");
  await app.keyboard.press("Tab");
  expect(app.value(FIELD)).toBe("");
  await app.press("Fix the failing check");
  expect(app.value(FIELD)).toBe("Fix the failing check");
});

test("a computer that does not reply is said after a while, and can be asked again", async () => {
  const { app, done } = await openChat([
    { rows: [], view: view(null, { connection: "waiting" }) },
    { rows: [], view: view(null, { connection: "failed" }) },
  ]);
  await app.waitFor("id:chat-loading");
  expect(app.shows("Still waiting for MacBook Pro")).toBe(false);
  await app.wait(9000);
  expect(app.shows("Still waiting for MacBook Pro")).toBe(true);
  await app.press("Try again");
  await app.press("Go on");
  await app.waitFor("This conversation did not load");
  await app.press("Try again");
  expect(done()).toEqual([["retry"], ["retry"]]);
});

test("a device that may only look gets the words and no field", async () => {
  const { app } = await openChat([
    { view: { ...IDLE, state: IDLE.state && { ...IDLE.state, mayType: false } } },
  ]);
  await app.waitFor("Looking at it now");
  expect(app.shows(FIELD)).toBe(false);
});

test("a decision whose outcome the computer does not know is not shown as done", async () => {
  const pending = makeFixtureSidebarInbox({
    approvals: [makeFixtureApproval({ id: "op-1", terminalId: "t1" })],
  });
  const { app, done } = await openChat([{}], { decide: () => "outcome_unknown" }, pending);
  await app.press("id:chat-approval-approve");
  await app.waitFor(DECISION_NOT_CONFIRMED);
  expect(app.shows("id:chat-approval-approve")).toBe(true);
  expect(done()).toEqual([["decide", "local", "op-1", "approve"]]);
});

test("an expired approval says what to do next", async () => {
  const expired = makeFixtureSidebarInbox({
    approvals: [makeFixtureApproval({ terminalId: "t1", state: "expired" })],
  });
  const { app } = await openChat([{}], {}, expired);
  await app.waitFor("Expired. Ask the agent to submit another Request.");
  expect(app.shows("id:chat-approval-approve")).toBe(false);
});

test("a row that grows is drawn in place, and the list follows it only from its end", async () => {
  const long = Array.from({ length: 60 }, (_, index) => reply(`r${index}`, `Paragraph ${index}`));
  const { app } = await openChat([
    { rows: long, view: WORKING },
    { rows: [...long, reply("last", "The end")], view: WORKING },
    { rows: [...long, reply("last", "The end of it"), reply("more", "And more")], view: WORKING },
  ]);
  await app.waitFor("Paragraph 59");
  await app.press("Go on");
  await app.waitFor("The end");
  expect(app.shows("id:chat-jump-to-latest")).toBe(false);

  await app.scroll("id:chat-list-p1", -2000);
  await app.press("Go on");
  await app.waitFor("1 new message");
  await app.press("id:chat-jump-to-latest");
  await app.waitFor("And more");
  await app.waitUntil(() => !app.shows("id:chat-jump-to-latest"));
});

test("the conversation runs behind the message field and ends above it", async () => {
  const long = Array.from({ length: 60 }, (_, index) => reply(`r${index}`, `Paragraph ${index}`));
  const { app } = await openChat([{ rows: long, view: WORKING }]);
  await app.waitFor("Paragraph 59");
  const box = (id: string) => {
    const found = app.layout(id);
    if (!found) throw new Error(`${id} is not on screen`);
    return { top: found.y, bottom: found.y + found.height };
  };
  await app.waitUntil(() => box("text:Paragraph 59").bottom < box("id:chat-card").top);
  expect(box("id:chat-list-p1").bottom).toBeGreaterThan(box("id:chat-card").bottom);

  // A field that grows moves the end up with it.
  const before = box("id:chat-card").top;
  await app.type(FIELD, "one\ntwo\nthree\nfour\nfive");
  await app.waitUntil(() => box("id:chat-card").top < before);
  await app.waitUntil(() => box("text:Paragraph 59").bottom < box("id:chat-card").top);
  expect(app.shows("id:chat-jump-to-latest")).toBe(false);
});

test("what a person opens at the end of the list stays under the pointer", async () => {
  const long = Array.from({ length: 60 }, (_, index) => reply(`r${index}`, `Paragraph ${index}`));
  const found = Array.from({ length: 30 }, (_, index) =>
    step(`s${index}`, { subject: `run ${index}` }),
  );
  const { app } = await openChat([{ rows: [...long, steps("w1", "Ran 30 commands")] }], {
    readDetail: () => detail({ steps: found }),
  });
  await app.waitFor("Ran 30 commands");
  const top = () => app.layout("text:Ran 30 commands")?.y;
  const before = top();
  await app.press("Ran 30 commands");
  await app.waitFor("run 1");
  expect(top()).toBe(before);
});

test("options that are typed for do not answer: Return on an empty field does nothing", async () => {
  const several = request([{ text: "Which one?", options: options("A", "B"), ownWords: false }]);
  const { app, done } = await openChat([{ view: view(status(PHASE.asking(several))) }]);
  await app.wait(READ);
  await app.submit(FIELD);
  expect(done()).toEqual([]);
  expect(app.shows("Which one?")).toBe(true);
});

test("a file the agent names opens with a press, and its menu has what this computer can do", async () => {
  const named = "`cmd+d` is in `src/menus.ts:42`, the notes are in `~/notes`.";
  let refusal: string | null = null;
  const { app, done } = await openChat([{ rows: [reply("a1", named)] }], {
    openInFinder: () => refusal,
  });
  // The room around code is part of what a press finds, so these are patterns.
  const file = "text:/^\\W*src.menus.ts:42\\W*$/";
  const folder = "text:/^\\W*~.notes\\W*$/";
  const labels = () => app.menu()?.flatMap(({ label }) => (label ? [label] : []));
  await app.press(file);
  await app.waitFor("Opened /Users/ada/code/sigo/src/menus.ts");

  await app.rightClick(file);
  expect(labels()).toEqual(["Peek", "Open in default app", "Reveal in Finder", "Copy path"]);
  await app.chooseMenuItem("Open in default app");
  await app.rightClick(file);
  await app.chooseMenuItem("Reveal in Finder");
  await app.press(folder);
  expect(app.shows("Opened /Users/ada/notes")).toBe(false);
  expect(done().map(([name]) => name)).toEqual([
    "openExternally",
    "revealInFinder",
    "openInFinder",
  ]);

  refusal = "not_directory";
  await app.press(folder);
  await app.waitFor("Opened /Users/ada/notes");

  await app.press("Switch computer");
  await app.rightClick(file);
  expect(labels()).toEqual(["Peek", "Copy path"]);
});

test("a web page and an address the agent names open outside, also in the look of code", async () => {
  const text =
    "Read [the guide](https://sigo.sh/guide), open `http://localhost:5173` or ask [Ada](mailto:ada@sigo.sh).";
  const { app, done } = await openChat([{ rows: [reply("a1", text)] }]);
  await app.press("the guide");
  await app.press("text:/^\\W*http:..localhost:5173\\W*$/");
  await app.press("Ada");
  expect(done()).toEqual([
    ["openUrl", "https://sigo.sh/guide"],
    ["openUrl", "http://localhost:5173"],
    ["openUrl", "mailto:ada@sigo.sh"],
  ]);
  await app.rightClick("the guide");
  expect(app.menu()?.map(({ label }) => label)).toEqual(["Open Link", "Copy Link"]);
});

test("Copy in a code block says Copied, and only the one that was pressed", async () => {
  const text = "One:\n\n```sh\npnpm check\n```\n\nTwo:\n\n```sh\npnpm test\n```";
  const { app } = await openChat([{ rows: [reply("a1", text)] }]);
  const words = () => app.texts().filter((shown) => /^Cop(?:y|ied)$/.test(shown));
  await app.waitUntil(() => words().length === 2);
  await app.hover("text:Copy >> nth=0");
  await app.press("Copy code >> nth=0");
  await app.waitUntil(() => words().includes("Copied"));
  expect(words()).toEqual(["Copied", "Copy"]);
  await app.wait(2000);
  expect(words()).toEqual(["Copy", "Copy"]);
});
