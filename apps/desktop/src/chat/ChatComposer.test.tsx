import { type App, expect, type PickFile, test } from "nsh/test";

import { command, PHASE, status, view } from "./fixtures/chat-samples.ts";
import { limitsOf } from "./fixtures/chat-scenes.ts";
import { FIELD, NOW, openChat, SEND } from "./fixtures/open-chat.ts";

const WORKING = view(status(PHASE.working("Running pnpm check", NOW - 65_000)));

/** Puts `text` in the place of what the field holds. */
async function write(app: App, text: string) {
  await app.clear(FIELD);
  await app.type(FIELD, text);
}

test("a setting is chosen from the agent's own list, and a refusal is said in its row", async () => {
  const choices = {
    choices: [
      { id: "opus", label: "Opus 5.6", description: "For complex work", current: true },
      { id: "haiku", label: "Haiku 5.5", description: "For quick answers", current: false },
    ],
    moreCommand: "/model",
    refusal: null,
  };
  const { app, done } = await openChat([{ view: WORKING }], {
    readChoices: () => choices,
    set: () => ({ code: 1, text: "Claude Code did not take that.", draft: "" }),
  });
  await app.press("Model: Opus 5.6");
  await app.waitFor("For quick answers");
  expect(
    app.shows("Only for this conversation. Changes when Claude Code is done with this turn."),
  ).toBe(true);
  await app.press("id:chat-choice-haiku");
  await app.waitFor("Claude Code did not take that.");
  expect(app.shows("Model: Opus 5.6")).toBe(true);

  await app.press("Model: Opus 5.6");
  await app.press("More models…");
  await app.waitUntil(() => done().length === 2);
  expect(done()).toEqual([
    ["set", "model", "haiku"],
    ["send", "/model", [], false],
  ]);
});

test("commands complete with Tab and run with Return, and Escape closes the list", async () => {
  const { app, done } = await openChat([{}], {
    readCommands: () => ({
      commands: [
        command("/compact", "Make it shorter", "[instructions]"),
        command("/status", "Show the version"),
      ],
      problem: null,
    }),
  });
  await app.type(FIELD, "/");
  await app.waitFor("Show the version");
  await app.keyboard.press("Escape");
  expect(app.shows("id:chat-commands")).toBe(false);
  await app.type(FIELD, "st");
  expect(app.shows("id:chat-commands")).toBe(false);

  await write(app, "/co");
  await app.waitFor("Make it shorter");
  await app.keyboard.press("Tab");
  expect(app.value(FIELD)).toBe("/compact ");
  await write(app, "/st");
  await app.waitFor("Show the version");
  await app.submit(FIELD);
  await app.waitUntil(() => done().length === 1);
  expect(done()).toEqual([["send", "/status", [], false]]);
  expect(app.value(FIELD)).toBe("");
});

test("a skill never runs by itself, and a list that did not load does not hold up a message", async () => {
  const { app, done } = await openChat([{}], {
    readCommands: () => ({
      commands: [command("/design", "Draw", "", { kind: 2, source: 1 })],
      problem: null,
    }),
  });
  await write(app, "/de");
  await app.waitFor("Draw");
  await app.submit(FIELD);
  expect(app.value(FIELD)).toBe("/design ");
  expect(done()).toEqual([]);

  const failed = await openChat([{}], {
    readCommands: () => ({ commands: [], problem: { reason: 1, text: "It took too long." } }),
  });
  await write(failed.app, "/status");
  expect(failed.app.shows("id:chat-commands")).toBe(false);
  await failed.app.submit(FIELD);
  await failed.app.waitUntil(() => failed.done().length === 1);
  expect(failed.done()).toEqual([["send", "/status", [], false]]);
});

const FIRST = "id:chat-attachment-1";
const PASTED = new URL("./fixtures/pasted-image.png", import.meta.url);
const PNG: PickFile = { name: "shot.png", type: "image/png", data: new Uint8Array([1, 2, 3]) };
const NOT_UPLOADED = { code: 1, text: "The image did not upload. Try again.", draft: "" };

const uploaded = (path: string) => ({ path, refusal: null });

async function pick(app: App, files: PickFile[]) {
  app.onPick(() => files);
  await app.press("id:chat-composer-plus");
  await app.press("Add image…");
}
const pasteScreenshot = (app: App) => app.paste(FIELD, { files: [PASTED.pathname] });

test("picked images upload, and go along in the order they were attached", async () => {
  let nth = 0;
  const { app, done } = await openChat([{}], {
    putImage: () => uploaded(`/tmp/${(nth += 1)}.png`),
  });
  await pick(app, [PNG, { name: "b.jpg", type: "image/jpeg", data: new Uint8Array([4]) }]);
  await app.waitFor("label:Picture 2");
  expect(app.picks()[0]?.filters[0]?.extensions).toEqual(["png", "jpg", "jpeg", "gif", "webp"]);
  await app.type(FIELD, "compare these");
  await app.press(SEND);
  await app.waitUntil(() => app.value(FIELD) === "" && !app.shows(FIRST));
  expect(done().map(([name, type]) => [name, type])).toEqual([
    ["putImage", "image/png"],
    ["putImage", "image/jpeg"],
    ["send", "compare these"],
  ]);
  expect(done().at(-1)?.[2]).toEqual(["/tmp/1.png", "/tmp/2.png"]);
});

test("a pasted screenshot can be sent on its own", async () => {
  const { app, done } = await openChat([{}], { putImage: () => uploaded("/tmp/1.png") });
  await pasteScreenshot(app);
  await app.waitFor("label:Picture 1");
  await app.press(SEND);
  await app.waitUntil(() => !app.shows(FIRST));
  expect(done().at(-1)).toEqual(["send", "", ["/tmp/1.png"], false]);
});

test("an image file copied in Finder attaches instead of typing its name", async () => {
  const { app } = await openChat([{}], { putImage: () => uploaded("/tmp/1.png") });
  await app.paste(FIELD, { text: "pasted-image.png", uris: [PASTED.href] });
  await app.waitFor("label:Picture 1");
  expect(app.value(FIELD)).toBe("");
});

test("pasted text, and other files' names, still go into the field", async () => {
  const { app, done } = await openChat([{}]);
  await app.paste(FIELD, { text: "\u4f60\u597d " });
  await app.paste(FIELD, { text: "notes.txt", uris: ["file:///tmp/notes.txt"] });
  // An office app copies a picture of the selected text beside the text.
  await app.paste(FIELD, { text: " total 42", files: [PASTED.pathname] });
  expect(app.value(FIELD)).toBe("\u4f60\u597d notes.txt total 42");
  expect(done()).toEqual([]);
});

test("an image that is too large, or did not upload, leaves the field and says why", async () => {
  const { app, done } = await openChat([{}], {
    putImage: () => ({ path: "", refusal: NOT_UPLOADED }),
  });
  await pick(app, [{ name: "huge.png", type: "image/png", data: new Uint8Array(8388609) }]);
  await app.waitFor("Only PNG, JPEG, GIF or WebP images up to 8 MiB can be attached.");
  expect(done()).toEqual([]);
  await pick(app, [PNG]);
  await app.waitFor(NOT_UPLOADED.text);
  expect(app.shows(FIRST)).toBe(false);
});

test("Send during an upload waits, then sends once and keeps what was typed since", async () => {
  let whileUploading = async () => {};
  const { app, done } = await openChat([{}], {
    putImage: async () => {
      await whileUploading();
      return uploaded("/tmp/a.png");
    },
  });
  let sentEarly = -1;
  // What runs during the upload runs inside it: a step ends once nothing is on its way.
  whileUploading = async () => {
    expect(app.shows("Uploading 1 image")).toBe(true);
    await app.press(SEND);
    expect(app.shows("Uploading 1 image. It is sent when that is done.")).toBe(true);
    await app.type(FIELD, " and then the footer");
    sentEarly = done().filter(([name]) => name === "send").length;
  };
  await app.type(FIELD, "fix this");
  await pasteScreenshot(app);
  await app.waitUntil(() => done().length === 2);
  expect(sentEarly).toBe(0);
  expect(done()[1]).toEqual(["send", "fix this", ["/tmp/a.png"], false]);
  expect(app.value(FIELD)).toBe("and then the footer");
});

test("a message that did not go in comes back with its images", async () => {
  const { app } = await openChat([{}], {
    putImage: () => uploaded("/tmp/a.png"),
    send: () => ({ code: 1, text: "MacBook Pro is offline.", draft: "" }),
  });
  await app.type(FIELD, "look");
  await pasteScreenshot(app);
  await app.waitFor("label:Picture 1");
  await app.press(SEND);
  await app.waitFor("MacBook Pro is offline.");
  expect(app.shows(FIRST)).toBe(true);
  expect(app.value(FIELD)).toBe("look");
});

const HINT = "Press Tab to use the suggestion";
const SUGGESTS = view(status(PHASE.idle("run the tests")));

test("the empty field shows the agent's suggestion, Tab takes it, and Return sends it", async () => {
  const { app, done } = await openChat([{ view: SUGGESTS }]);
  await app.waitFor("text:run the tests");
  expect(app.value(FIELD)).toBe("");
  expect(app.accessibility(FIELD)?.description).toBe(HINT);
  expect(app.accessibility(FIELD)?.label).toBe("Message Claude Code");
  // An empty field still sends nothing.
  await app.submit(FIELD);
  expect(done()).toEqual([]);

  await app.keyboard.press("Tab");
  expect(app.value(FIELD)).toBe("run the tests");
  await app.submit(FIELD);
  await app.waitUntil(() => done().length === 1);
  expect(done()).toEqual([["send", "run the tests", [], false]]);
});

test("Tab takes no suggestion while an input method composes, and leaves a draft alone", async () => {
  const { app } = await openChat([{ view: SUGGESTS }]);
  await app.waitFor("text:run the tests");
  await app.compose(FIELD, "ni");
  await app.keyboard.press("Tab");
  expect(app.value(FIELD)).toBe("");
  await app.compose(FIELD, "");
  await app.type(FIELD, "fix");
  await app.keyboard.press("Tab");
  expect(app.value(FIELD)).toBe("fix");
});

const LIMITS = "id:chat-limits";
const limited = (reading: string) => view(status(PHASE.idle(), { limits: limitsOf(reading, NOW) }));

test("the limits stand beside the settings, and hovering them shows each window", async () => {
  const { app } = await openChat([{ view: limited("normal") }, {}]);
  await app.waitFor("Limits: 5 hours 28%, This week 16%");
  expect(app.shows("28%")).toBe(true);
  await app.hover(LIMITS);
  await app.waitFor("Updated 2 min ago");
  expect(app.shows("resets at 11:40")).toBe(true);
  expect(app.shows("16%")).toBe(true);
  await app.press("Go on");
  expect(app.shows(LIMITS)).toBe(false);
});

test("the keyboard on the limits opens their card, and Escape closes it", async () => {
  const { app } = await openChat([{ view: limited("normal") }]);
  await app.waitFor(LIMITS);
  for (let tabs = 0; tabs < 16 && !app.shows("Updated 2 min ago"); tabs += 1) {
    await app.keyboard.press("Tab");
  }
  expect(app.shows("Updated 2 min ago")).toBe(true);
  await app.keyboard.press("Escape");
  await app.wait(500);
  expect(app.shows("Updated 2 min ago")).toBe(false);
});

test("a limit that is used up is drawn in the danger color", async () => {
  const { app } = await openChat([{ view: limited("used") }]);
  await app.waitFor("This week is used up");
  await app.hover(LIMITS);
  await app.waitFor("Updated 2 min ago");
  const color = (name: string) => app.viewStyle(`id:chat-limits-bar-${name}`)?.backgroundColor;
  expect(["#dc2626ff", "#f87171ff"]).toContain(color("This week")?.toLowerCase());
  expect(color("5 hours") === color("This week")).toBe(false);
});
