import { type App, expect, open, test } from "nsh/test";

/** Longer than the time a question must be in front before a key counts (decision 0173). */
const READ = 700;

function openThread(state: Record<string, string>): Promise<App> {
  return open("./fixtures/ChatThread.fixture.tsx", {
    platform: "macos",
    reducedMotion: true,
    clock: {},
    storage: { sigo_fixture_state: JSON.stringify({ status: "open", ...state }) },
  });
}

const log = (app: App) => app.storage()["chat_log"] ?? "";

test("short answers are buttons above the message field, and a key counts once it is read", async () => {
  const app = await openThread({ requestMode: "options" });
  await app.waitFor("id:chat-next-step");
  expect(app.shows("Mark as unverified")).toBe(true);
  expect(app.shows("1. Mark as unverified")).toBe(false);
  await app.keyboard.press("2");
  expect(app.shows("Wait for Android")).toBe(true);

  await app.wait(READ);
  await app.keyboard.press("2");
  // Nobody else waits, so there is nothing to offer.
  await app.waitUntil(() => !app.shows("id:chat-next-step"));
  expect(app.shows("Wait for Android")).toBe(false);
});

test("a number typed in the message field answers nothing", async () => {
  const app = await openThread({ requestMode: "options" });
  await app.waitFor("id:chat-next-step");
  await app.wait(READ);
  await app.type("id:chat-composer-input", "1");
  expect(app.shows("Mark as unverified")).toBe(true);
});

test("answers that need a description stay rows in the message box", async () => {
  const app = await openThread({ requestMode: "question" });
  await app.waitFor("id:chat-permission-card");
  expect(app.shows("id:chat-next-step")).toBe(false);
  await app.wait(READ);
  await app.keyboard.press("1");
  await app.waitUntil(() => !app.shows("id:chat-permission-card"));
  expect(app.shows("id:chat-next-step")).toBe(false);
});

test("a finished turn with changes offers what to do with it, in words", async () => {
  const app = await openThread({ plan: "done" });
  await app.waitFor("Open a pull request");
  await app.press("id:chat-next-2");
  expect(log(app)).toBe("Explain it to me");
  await app.wait(READ);
  await app.keyboard.press("1");
  expect(log(app)).toBe("Open a pull request");
});

test("after an answer comes the next one that waits", async () => {
  const app = await openThread({ next: "next" });
  await app.waitFor("Next: Computer slowdown check");
  await app.press("id:chat-next-waiting");
  expect(log(app)).toBe("next");
});
