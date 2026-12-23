import { expect, open, test } from "nsh/test";

type Reply = () => string | Promise<string>;

const NOT_STOPPED = JSON.stringify({
  status: "failed",
  reason: "not_stopped",
  title: "Stop did not take effect",
  message: "The agent is still working.",
});
const STOPPED = JSON.stringify({ status: "stopped", handedBack: null });

const SETTINGS = [
  {
    id: "model",
    name: "Model",
    value: "sonnet",
    label: "Sonnet",
    choices: [
      { value: "sonnet", name: "Sonnet" },
      { value: "opus", name: "Opus" },
    ],
  },
];

const QUESTION = {
  entryId: "ask-1",
  source: "conversation",
  question: "Allow cargo test?",
  options: [{ label: "1. Yes", keys: ["1"] }],
  settled: false,
};

/** Opens a Chat pane with messages in it over a native side whose replies the test controls. */
async function openChat(snapshot: Record<string, unknown> = {}, approvalState = "") {
  const replies: Record<string, Reply> = {};
  const calls: unknown[][] = [];
  const reply =
    (action: string) =>
    (...args: unknown[]) => {
      calls.push([action, ...args]);
      const next = replies[action];
      if (!next) throw new Error(`no reply scripted for ${action}`);
      return next();
    };
  const app = await open("./ChatPane.actions.fixture.tsx", {
    width: 900,
    height: 800,
    storage: { sigo_fixture_approval: approvalState },
    modules: {
      "sigo-native": {
        "SigoChat.open": "chat-1",
        "SigoChat.snapshot": JSON.stringify({
          version: 1,
          status: "connected",
          agentName: "Claude Code",
          composerState: "ready",
          rows: [
            { id: "u1", kind: "message", role: "user", title: "You", text: "Fix the build" },
            { id: "a1", kind: "message", role: "assistant", text: "Looking at it now" },
          ],
          configOptions: SETTINGS,
          ...snapshot,
        }),
        // No further snapshots: the conversation stays as it is for the whole test.
        "SigoChat.nextSnapshot": "",
        "SigoChat.stopTurn": reply("stop"),
        "SigoChat.sendMessage": reply("send"),
        "SigoChat.answerPermission": reply("answer"),
        "SigoChat.setConfig": reply("setConfig"),
        "SigoInbox.decideOperationApproval": reply("decide"),
      },
    },
  });
  await app.waitFor("Looking at it now");
  return { app, replies, calls };
}

const WORKING = { streaming: true, composerState: "streaming" };
const INPUT = "id:chat-composer-input";

test("a failed Stop stays in the pane, opens the terminal, and clears once Stop works", async () => {
  const { app, replies } = await openChat(WORKING);
  replies.stop = () => NOT_STOPPED;
  await app.press("id:chat-composer-stop");
  await app.waitFor("Stop did not take effect");
  expect(app.shows("The agent is still working.")).toBe(true);
  expect(app.shows("Looking at it now")).toBe(true);

  await app.press("Open terminal");
  await app.waitFor("Terminal view active");
  expect(app.shows("id:chat-notice")).toBe(true);

  replies.stop = () => STOPPED;
  await app.press("id:chat-composer-stop");
  expect(app.shows("id:chat-notice")).toBe(false);
});

test("the user can dismiss the notice", async () => {
  const { app, replies } = await openChat(WORKING);
  replies.stop = () => NOT_STOPPED;
  await app.press("id:chat-composer-stop");
  await app.waitFor("id:chat-notice");
  await app.press("id:chat-notice-dismiss");
  expect(app.shows("id:chat-notice")).toBe(false);
});

test("a rejected Stop never looks like a success", async () => {
  const { app, replies } = await openChat(WORKING);
  replies.stop = () => Promise.reject(new Error("desktop runtime is shutting down"));
  await app.press("id:chat-composer-stop");
  await app.waitFor("This may not have reached the agent");
});

test("a failed send says why and keeps the draft; the next send clears both", async () => {
  const { app, replies, calls } = await openChat();
  replies.send = () =>
    JSON.stringify({
      status: "failed",
      reason: "unavailable",
      title: "Your message was not sent",
      message: "This terminal can no longer take input.",
    });
  await app.type(INPUT, "run the tests");
  await app.press("id:chat-composer-send");
  await app.waitFor("This terminal can no longer take input.");
  expect(app.value(INPUT)).toBe("run the tests");

  replies.send = () => JSON.stringify({ status: "sent" });
  await app.press("id:chat-composer-send");
  expect(app.shows("id:chat-notice")).toBe(false);
  expect(app.value(INPUT)).toBe("");
  expect(calls).toEqual([
    ["send", "chat-1", "run the tests", false],
    ["send", "chat-1", "run the tests", false],
  ]);
});

test("unsent terminal text keeps its own prompt instead of the notice", async () => {
  const { app, replies } = await openChat({ draftConflict: "typed in terminal" });
  replies.send = () => JSON.stringify({ status: "has_draft", draft: "typed in terminal" });
  await app.type(INPUT, "run the tests");
  await app.press("id:chat-composer-send");
  expect(app.shows("id:chat-notice")).toBe(false);
  expect(app.shows("Replace and send")).toBe(true);
  expect(app.value(INPUT)).toBe("run the tests");
});

test("a failed answer says why and a later answer clears it", async () => {
  const { app, replies } = await openChat({
    activePermission: QUESTION,
    composerState: "needs_permission",
  });
  replies.answer = () =>
    JSON.stringify({
      status: "failed",
      reason: "stale",
      title: "Your answer was not sent",
      message: "The question is no longer open. Check the terminal.",
    });
  await app.press("id:chat-perm-option-1");
  await app.waitFor("The question is no longer open. Check the terminal.");
  expect(app.shows("Allow cargo test?")).toBe(true);

  replies.answer = () => JSON.stringify({ status: "answered", via: "conversation" });
  await app.press("id:chat-perm-option-1");
  expect(app.shows("id:chat-notice")).toBe(false);
});

test("a failed setting says why and a later change clears it", async () => {
  const { app, replies } = await openChat();
  replies.setConfig = () =>
    JSON.stringify({
      status: "failed",
      reason: "failed",
      title: "The agent did not take that setting",
      message: "You can change it in the terminal.",
    });
  await app.press("Model: Sonnet");
  await app.waitFor("Opus");
  await app.press("Opus");
  await app.waitFor("The agent did not take that setting");

  replies.setConfig = () => JSON.stringify({ status: "set" });
  await app.press("Model: Sonnet");
  await app.waitFor("Opus");
  await app.press("Opus");
  expect(app.shows("id:chat-notice")).toBe(false);
});

/** Presses Stop, and types into the message field while the agent has not confirmed it yet. */
async function stopWhileTyping(outcome: string) {
  const { app, replies } = await openChat(WORKING);
  replies.stop = async () => {
    await app.type(INPUT, "and the lint errors");
    return outcome;
  };
  await app.press("id:chat-composer-stop");
  return app;
}

test("Stop before the answer puts the message ahead of what was typed since", async () => {
  const app = await stopWhileTyping(
    JSON.stringify({ status: "stopped", handedBack: "Fix the build" }),
  );
  await app.waitUntil(() => app.value(INPUT) === "Fix the build\nand the lint errors");
});

test("Stop after the answer began leaves the message field alone", async () => {
  const app = await stopWhileTyping(STOPPED);
  await app.waitFor("Looking at it now");
  expect(app.value(INPUT)).toBe("and the lint errors");
});

test("a decision whose outcome the computer does not know is not shown as done", async () => {
  const { app, replies, calls } = await openChat({}, "pending");
  replies.decide = () => "outcome_unknown";
  await app.press("id:chat-approval-approve");
  await app.waitFor("Could not confirm the decision");
  expect(calls).toEqual([["decide", "local", "op-1", "approve"]]);

  // The first decision counts, so the card itself tells about this one.
  replies.decide = () => "declined";
  await app.press("id:chat-approval-approve");
  expect(app.shows("id:chat-notice")).toBe(false);
});

test("an expired approval says what to do next", async () => {
  const { app } = await openChat({}, "expired");
  expect(app.shows("Expired")).toBe(true);
  expect(app.shows("Ask the agent to submit another Request.")).toBe(true);
  expect(app.shows("id:chat-approval-approve")).toBe(false);
});
