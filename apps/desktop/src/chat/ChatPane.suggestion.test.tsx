import { expect, open, test } from "nsh/test";

const MINUTE = 60_000;
const FIELD = "id:chat-composer-input";
const PLACEHOLDER = "text:Message Claude Code";
const HINT = "Press Tab to use the suggestion";

/** The conversation that the native side reports, which stays as it is for the whole test. */
function snapshot(suggests: boolean): string {
  return JSON.stringify({
    version: 1,
    status: "connected",
    agentName: "Claude Code",
    suggestsNextMessage: suggests,
    composerState: "ready",
    rows: [{ id: "a1", kind: "message", role: "assistant", text: "The build is fixed" }],
  });
}

type Suggest = () => string | null | Promise<string | null>;

async function openFixture(entry: string, suggest: Suggest, suggests = true) {
  const reads: unknown[] = [];
  const sent: unknown[] = [];
  const app = await open(entry, {
    platform: "macos",
    width: 900,
    height: 800,
    clock: { time: new Date(2026, 11, 11, 13, 0).getTime() },
    modules: {
      "sigo-native": {
        "SigoChat.open": "chat-1",
        "SigoChat.snapshot": snapshot(suggests),
        "SigoChat.nextSnapshot": "",
        "SigoChat.readAgentLimits": "null",
        "SigoChat.readSuggestion": async (id: unknown) => {
          reads.push(id);
          return JSON.stringify(await suggest());
        },
        "SigoChat.sendMessage": (_id: unknown, text: unknown) => {
          sent.push(text);
          return JSON.stringify({ status: "sent" });
        },
      },
    },
  });
  await app.waitFor("The build is fixed");
  return {
    app,
    reads,
    sent,
    description: () => app.accessibility(FIELD)?.description ?? "",
    /** Gives the field the keyboard: an input method ends a composition that it never began. */
    focus: () => app.compose(FIELD, ""),
    /** The box around the field is drawn differently while the field has the keyboard. */
    box: () => JSON.stringify(app.viewStyle("id:chat-composer-box")),
  };
}

/** Opens Chat over the native side that the test plays. */
const openChat = (suggest: Suggest, suggests?: boolean) =>
  openFixture("./ChatPane.usage.fixture.tsx", suggest, suggests);

/** Opens Chat over a conversation that the buttons of its fixture change. */
const openChanging = (suggest: Suggest) =>
  openFixture("./ChatPane.suggestion.fixture.tsx", suggest);

test("the empty field shows the agent's suggestion, Tab takes it, and Return sends it", async () => {
  const { app, reads, sent, description, focus } = await openChat(() => "run the tests");
  expect(app.shows(PLACEHOLDER)).toBe(true);
  expect(description()).toBe("");

  await app.waitFor("text:run the tests");
  expect(app.shows(PLACEHOLDER)).toBe(false);
  expect(app.value(FIELD)).toBe("");
  expect(description()).toBe(HINT);
  expect(app.accessibility(FIELD)?.label).toBe("Message Claude Code");
  expect(reads).toEqual(["chat-1"]);

  await focus();
  // An empty field still sends nothing.
  await app.submit(FIELD);
  expect(sent).toEqual([]);

  await app.keyboard.press("Tab");
  expect(app.value(FIELD)).toBe("run the tests");
  expect(description()).toBe("");
  await app.type(FIELD, " again");
  expect(app.value(FIELD)).toBe("run the tests again");
  await app.submit(FIELD);
  expect(sent).toEqual(["run the tests again"]);
});

test("Tab leaves a draft alone and moves the focus on", async () => {
  const { app, box } = await openChat(() => "run the tests");
  await app.waitFor("text:run the tests");
  const idle = box();
  await app.type(FIELD, "fix");
  expect(box() === idle).toBe(false);
  await app.keyboard.press("Tab");
  expect(app.value(FIELD)).toBe("fix");
  expect(box()).toBe(idle);
});

test("without a suggestion Tab moves the focus on", async () => {
  const { app, box, focus } = await openChat(() => null);
  const idle = box();
  await focus();
  expect(box() === idle).toBe(false);
  await app.keyboard.press("Tab");
  expect(app.value(FIELD)).toBe("");
  expect(box()).toBe(idle);
});

test("Shift+Tab moves the focus back past a suggestion", async () => {
  const { app, box, focus } = await openChat(() => "run the tests");
  await app.waitFor("text:run the tests");
  const idle = box();
  await focus();
  await app.keyboard.press("shift+tab");
  expect(app.value(FIELD)).toBe("");
  expect(box()).toBe(idle);
  expect(app.shows("text:run the tests")).toBe(true);
});

test("Tab outside the message field takes no suggestion", async () => {
  const { app } = await openChat(() => "run the tests");
  await app.waitFor("text:run the tests");
  await app.keyboard.press("Tab");
  expect(app.value(FIELD)).toBe("");
});

test("Tab takes no suggestion while an input method composes", async () => {
  const { app } = await openChat(() => "run the tests");
  await app.waitFor("text:run the tests");
  await app.compose(FIELD, "ni");
  await app.keyboard.press("Tab");
  expect(app.value(FIELD)).toBe("");

  await app.compose(FIELD, "");
  await app.keyboard.press("Tab");
  expect(app.value(FIELD)).toBe("run the tests");
});

test("Chat asks a few times over about a minute, and stops at the first suggestion", async () => {
  let answer: string | null = null;
  const { app, reads } = await openChanging(() => answer);
  await app.wait(MINUTE);
  const tries = reads.length;
  expect(tries).toBeGreaterThan(2);
  expect(tries).toBeLessThan(10);
  await app.wait(5 * MINUTE);
  expect(reads.length).toBe(tries);

  // The next turn is read again.
  answer = "commit it";
  await app.press("New entry");
  await app.waitFor("text:commit it");
  const found = reads.length;
  await app.wait(5 * MINUTE);
  expect(reads.length).toBe(found);
});

test("a suggestion stays when something other than the conversation changes", async () => {
  const { app, reads } = await openChanging(() => "run the tests");
  await app.waitFor("text:run the tests");
  await app.press("Commands arrive");
  expect(app.shows("text:run the tests")).toBe(true);
  await app.press("Switch view");
  await app.press("Switch view");
  expect(app.shows("text:run the tests")).toBe(true);
  expect(reads.length).toBe(1);
});

test("a failed read is tried again", async () => {
  let online = false;
  const { app } = await openChat(() =>
    online ? "run the tests" : Promise.reject(new Error("Computer is offline")),
  );
  await app.wait(1500);
  expect(app.shows(PLACEHOLDER)).toBe(true);
  online = true;
  await app.waitFor("text:run the tests");
});

for (const change of ["Agent works", "Agent asks", "New entry", "Reconnect"]) {
  test(`a suggestion goes and does not come back: ${change}`, async () => {
    let answer: string | null = "run the tests";
    const { app, description } = await openChanging(() => answer);
    await app.waitFor("text:run the tests");
    answer = null;
    await app.press(change);
    expect(app.shows("text:run the tests")).toBe(false);
    expect(description()).toBe("");
    await app.press("Agent is free");
    await app.wait(MINUTE);
    expect(app.shows("text:run the tests")).toBe(false);
  });
}

test("a message on its way takes the suggestion with it", async () => {
  let answer: string | null = "run the tests";
  const { app, sent } = await openChat(() => answer);
  await app.waitFor("text:run the tests");
  answer = null;
  await app.type(FIELD, "stop here");
  await app.submit(FIELD);
  expect(sent).toEqual(["stop here"]);
  expect(app.value(FIELD)).toBe("");
  expect(app.shows("text:run the tests")).toBe(false);
  expect(app.shows(PLACEHOLDER)).toBe(true);
});

test("an agent that never drafts a message is not asked", async () => {
  const { app, reads } = await openChat(() => "run the tests", false);
  await app.wait(2 * MINUTE);
  expect(reads).toEqual([]);
  expect(app.shows(PLACEHOLDER)).toBe(true);
});

test("a working agent and a hidden Chat are not asked", async () => {
  const { app, reads } = await openChanging(() => null);
  await app.press("Agent works");
  const before = reads.length;
  await app.wait(2 * MINUTE);
  expect(reads.length).toBe(before);

  await app.press("Switch view");
  await app.press("Agent is free");
  await app.wait(2 * MINUTE);
  expect(reads.length).toBe(before);

  await app.press("Switch view");
  await app.wait(1500);
  expect(reads.length).toBe(before + 1);
});
