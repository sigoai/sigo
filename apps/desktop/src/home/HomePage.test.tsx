import { type App, expect, open, test } from "nsh/test";

const TITLE = "Mark the Android items as unverified and move on to done?";
/** Longer than the time a card must be in front before a key counts. */
const READ = 700;
/** Longer than an answer is held. */
const HELD = 5_200;

function openHome(state: string): Promise<App> {
  return open("./DeskHome.fixture.tsx", {
    platform: "macos",
    reducedMotion: true,
    clock: {},
    storage: { sigo_fixture_state: JSON.stringify({ state }) },
  });
}

const log = (app: App) => app.storage()["home_log"] ?? "";

test("a number key answers the card in front once it has been read, and Command-Z takes it back", async () => {
  const app = await openHome("needsYou");
  await app.waitFor(TITLE);
  expect(app.shows("3 things need you")).toBe(true);
  await app.keyboard.press("1");
  expect(app.shows("id:home-notice")).toBe(false);

  await app.wait(READ);
  await app.keyboard.press("1");
  await app.waitFor("id:home-notice");
  expect(app.shows("Answered “Mark as unverified”")).toBe(true);
  expect(app.shows(TITLE)).toBe(false);
  // The next card has just come up, so the same key says nothing about it.
  await app.keyboard.press("1");
  expect(app.shows("2 things need you")).toBe(true);

  await app.keyboard.press("cmd+z");
  await app.waitFor(TITLE);
  expect(app.shows("id:home-notice")).toBe(false);
  await app.wait(HELD);
  expect(log(app)).toBe("");

  await app.press("id:home-answer-1");
  await app.wait(HELD);
  expect(log(app)).toBe("send SIGO-13 wrap-up: Mark as unverified");
  expect(app.shows("id:home-notice")).toBe(false);
});

test("an answer that did not leave comes back with the reason", async () => {
  const app = await openHome("needsYou");
  await app.waitFor(TITLE);
  await app.press("id:home-answer-2");
  expect(app.shows("id:home-card-problem")).toBe(false);
  await app.wait(HELD);
  await app.waitFor("id:home-card-problem");
  expect(app.shows(TITLE)).toBe(true);
});

test("a guardrail takes Command-Return on the card, and no number key", async () => {
  const app = await openHome("guardrail");
  await app.waitFor("Add an index to the orders table");
  await app.keyboard.press("cmd+Enter");
  expect(app.shows("id:home-notice")).toBe(false);
  await app.wait(READ);
  await app.keyboard.press("1");
  expect(app.shows("id:home-notice")).toBe(false);
  await app.keyboard.press("cmd+Enter");
  await app.waitFor("Answered “Approve”");
});

test("a request says what it does, for whom, and where, with or without agents", async () => {
  for (const [state, title] of [
    ["guardrail", "4 things need you"],
    ["approvalAlone", "1 thing needs you"],
    ["approvalFallback", "1 thing needs you"],
  ] as const) {
    const app = await openHome(state);
    await app.waitFor("Add an index to the orders table");
    expect(app.shows(title)).toBe(true);
    for (const text of ["Agent", "claude", "From", "MacBook Pro", "Target", "cloud-1"]) {
      expect(app.texts()).toContain(text);
    }
    expect(app.shows("id:home-answer-approve")).toBe(true);
    expect(app.shows("id:home-answer-decline")).toBe(true);
  }
});

test("a decision takes the keyboard, and cannot be given twice while it is sent", async () => {
  const app = await openHome("guardrailSlow");
  await app.waitFor("id:home-answer-approve");
  // From the card to Approve, then to Decline.
  await app.keyboard.press("Tab");
  await app.keyboard.press("Tab");
  await app.keyboard.press("Enter");
  await app.waitFor("Answered “Decline”");
  await app.wait(HELD);
  expect(log(app)).toBe("send Claude Code: Decline");
  expect(app.shows("id:home-answer-approve")).toBe(false);
  expect(app.shows("id:home-answer-decline")).toBe(false);
  expect(app.shows("3 things need you")).toBe(true);
});

test("a decision nobody can confirm keeps its card and is not sent again", async () => {
  const app = await openHome("guardrailLost");
  await app.press("id:home-answer-approve");
  await app.wait(HELD);
  await app.waitFor("id:home-card-problem");
  expect(app.shows("Could not confirm the decision. Check the Request before trying again.")).toBe(
    true,
  );
  expect(app.shows("Add an index to the orders table")).toBe(true);
  expect(app.shows("id:home-answer-approve")).toBe(true);
  expect(app.shows("4 things need you")).toBe(true);
  await app.wait(HELD);
  expect(log(app)).toBe("send Claude Code: Approve");
});

test("a request of a computer that is not connected says where to decide", async () => {
  const app = await openHome("approvalOffline");
  await app.waitFor("Mac mini is not connected. Approve or decline on that computer.");
  expect(app.shows("id:home-answer-approve")).toBe(false);
  expect(app.shows("id:home-answer-decline")).toBe(false);
});

test("the message field keeps its keys, says where it runs, and starts the chosen agent", async () => {
  const app = await openHome("needsYou");
  await app.waitFor("id:home-message-input");
  await app.wait(READ);
  await app.type("id:home-message-input", "Add 1 test");
  await app.keyboard.press("2");
  expect(app.shows("id:home-notice")).toBe(false);
  expect(app.value("id:home-message-input")).toContain("Add 1 test");

  await app.press("Explain this repo to me");
  expect(app.value("id:home-message-input")).toBe("Explain this repo to me");
  await app.press("id:home-space-edgex-web");
  await app.press("id:home-agent-codex");
  // Not installed on this computer, so it is not offered.
  expect(app.shows("id:home-agent-openCode")).toBe(false);
  await app.press("id:home-start");
  await app.waitUntil(() => app.value("id:home-message-input") === "");
  expect(log(app)).toBe("start Codex in edgex-web elsewhere: Explain this repo to me");
});

test("files join the message by path, on this computer only", async () => {
  const app = await openHome("calm");
  await app.waitFor("id:home-add-file");
  await app.dropFiles("id:home-message", ["file:///Users/dev/my%20notes.md"]);
  expect(app.value("id:home-message-input")).toBe('"/Users/dev/my notes.md" ');
  await app.press("id:home-space-media");
  expect(app.shows("id:home-add-file")).toBe(false);
  await app.dropFiles("id:home-message", ["file:///Users/dev/other.md"]);
  expect(app.value("id:home-message-input")).toBe('"/Users/dev/my notes.md" ');
});

test("Return picks an option only after an arrow key moved to it", async () => {
  const app = await openHome("needsYou");
  await app.waitFor(TITLE);
  await app.wait(READ);
  await app.keyboard.press("Enter");
  expect(app.shows("id:home-notice")).toBe(false);
  await app.keyboard.press("ArrowRight");
  await app.keyboard.press("ArrowRight");
  await app.keyboard.press("Enter");
  await app.waitFor("Answered “Fail to send”");
});

test("Home opens in the message field when nothing waits", async () => {
  const app = await openHome("calm");
  await app.waitFor("id:home-message-input");
  await app.keyboard.press("x");
  expect(app.value("id:home-message-input")).toBe("x");
});

test("Home stands in for the panes while there is no Space, even with a terminal running", async () => {
  const app = await openHome("firstUse");
  await app.waitFor("id:home-message-input");
});

test("a card shows its keys only while they work, and Command-N goes to the message field", async () => {
  const app = await openHome("needsYou");
  await app.waitFor(TITLE);
  expect(app.texts()).toContain("1");
  const writing = await openHome("writing");
  await writing.waitFor(TITLE);
  await writing.keyboard.press("x");
  expect(writing.value("id:home-message-input")).toBe("x");
  expect(writing.texts()).not.toContain("1");
});
