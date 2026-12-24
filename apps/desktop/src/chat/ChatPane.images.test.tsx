import { type App, expect, open, type PickFile, test } from "nsh/test";

const INPUT = "id:chat-composer-input";
const SEND = "id:chat-composer-send";
const FIRST = "id:chat-attachment-1";
const PASTED = new URL("./fixtures/pasted-image.png", import.meta.url);
const UPLOADING_ONE = "Uploading 1 image";
const WAITS_FOR_ONE = "Uploading 1 image. It is sent when that is done.";
const NOT_UPLOADED = "The image did not upload. Try again.";
const REFUSED = "Only PNG, JPEG, GIF or WebP images up to 8 MiB can be attached.";

const uploaded = (path: string) => JSON.stringify({ status: "uploaded", path });
const FAILED = JSON.stringify({
  status: "failed",
  reason: "failed",
  title: "The image was not attached",
  message: NOT_UPLOADED,
});
const SENT = JSON.stringify({ status: "sent" });

/**
 * Opens a live Chat pane. A step waits for the replies to the calls it causes, so what happens
 * during an upload runs inside `replies.upload`.
 */
async function openChat(snapshot: Record<string, unknown> = {}) {
  const uploads: { readonly id: string; readonly type: string }[] = [];
  const cancelled: string[] = [];
  const sent: unknown[][] = [];
  const replies = {
    send: SENT,
    stop: JSON.stringify({ status: "stopped", handedBack: null }),
    upload: (nth: number): string | Promise<string> => uploaded(`'/tmp/${nth}.png'`),
  };
  const app = await open("./ChatPane.actions.fixture.tsx", {
    width: 900,
    height: 800,
    modules: {
      "sigo-native": {
        "SigoChat.open": "chat-1",
        "SigoChat.snapshot": JSON.stringify({
          version: 1,
          status: "connected",
          agentName: "Claude Code",
          composerState: "ready",
          rows: [{ id: "a1", kind: "message", role: "assistant", text: "Ready when you are" }],
          ...snapshot,
        }),
        // No further snapshots: the conversation stays as it is for the whole test.
        "SigoChat.nextSnapshot": "",
        "SigoChat.uploadImage": (session: string, id: string, type: string) => {
          expect(session).toBe("chat-1");
          return replies.upload(uploads.push({ id, type }));
        },
        "SigoChat.cancelImage": (_session: string, id: string) => {
          cancelled.push(id);
          return true;
        },
        "SigoChat.sendMessage": (...args: unknown[]) => {
          sent.push(args);
          return replies.send;
        },
        "SigoChat.stopTurn": () => replies.stop,
      },
    },
  });
  await app.waitFor("Ready when you are");
  return { app, uploads, cancelled, sent, replies };
}

const PNG: PickFile = { name: "shot.png", type: "image/png", data: new Uint8Array([1, 2, 3]) };

async function pick(app: App, files: PickFile[]) {
  app.onPick(() => files);
  await app.press("id:chat-composer-plus");
  await app.waitFor("Attach image...");
  await app.press("id:chat-plus-attach-image");
}

const pasteScreenshot = (app: App) => app.paste(INPUT, { files: [PASTED.pathname] });

test("picked images upload, and go ahead of the text in the order they were attached", async () => {
  const { app, uploads, sent, replies } = await openChat();
  replies.upload = async (nth) => {
    // The second image finishes first.
    if (nth === 1) await app.waitFor(UPLOADING_ONE);
    return uploaded(`'/tmp/${nth}.png'`);
  };
  await pick(app, [PNG, { name: "b.jpg", type: "image/jpeg", data: new Uint8Array([4]) }]);
  await app.waitFor("label:Picture 2");
  expect(app.picks()[0]?.filters[0]?.extensions).toEqual(["png", "jpg", "jpeg", "gif", "webp"]);
  expect(uploads.map((each) => each.type)).toEqual(["image/png", "image/jpeg"]);
  await app.waitUntil(() => !app.shows(UPLOADING_ONE));
  await app.type(INPUT, "compare these");
  // Decision D3: a path never shows in the draft.
  expect(app.value(INPUT)).toBe("compare these");
  await app.press(SEND);
  await app.waitUntil(() => app.value(INPUT) === "" && !app.shows(FIRST));
  expect(sent).toEqual([["chat-1", "'/tmp/1.png' '/tmp/2.png' compare these", false]]);
});

test("a pasted screenshot can be sent on its own", async () => {
  const { app, uploads, sent } = await openChat();
  await pasteScreenshot(app);
  await app.waitFor("label:Picture 1");
  expect(uploads[0]?.type).toBe("image/png");
  await app.press(SEND);
  await app.waitUntil(() => !app.shows(FIRST));
  expect(sent).toEqual([["chat-1", "'/tmp/1.png'", false]]);
});

test("an image file copied in Finder attaches instead of typing its name", async () => {
  const { app, uploads } = await openChat();
  await app.paste(INPUT, { text: "pasted-image.png", uris: [PASTED.href] });
  await app.waitFor("label:Picture 1");
  expect(uploads[0]?.type).toBe("image/png");
  expect(app.value(INPUT)).toBe("");
});

test("pasted text, and other files' names, still go into the field", async () => {
  const { app, uploads } = await openChat();
  await app.paste(INPUT, { text: "你好 " });
  await app.paste(INPUT, { text: "notes.txt", uris: ["file:///tmp/notes.txt"] });
  // An office app copies a picture of the selected text beside the text.
  await app.paste(INPUT, { text: " total 42", files: [PASTED.pathname] });
  expect(app.value(INPUT)).toBe("你好 notes.txt total 42");
  expect(uploads.length).toBe(0);
});

test("removing an uploading image cancels it", async () => {
  const { app, uploads, cancelled, replies } = await openChat();
  replies.upload = async () => {
    await app.press("Remove Picture 1");
    expect(app.shows(FIRST)).toBe(false);
    return JSON.stringify({ status: "cancelled" });
  };
  await pasteScreenshot(app);
  await app.waitUntil(() => cancelled.length === 1);
  expect(cancelled).toEqual([uploads[0]?.id]);
  expect(app.shows("id:toast-item-chat-image-failed")).toBe(false);
});

test("an image over the size limit is not attached and says why", async () => {
  const { app, uploads } = await openChat();
  await pick(app, [{ name: "huge.png", type: "image/png", data: new Uint8Array(8388609) }]);
  await app.waitFor(REFUSED);
  expect(app.shows(FIRST)).toBe(false);
  expect(uploads.length).toBe(0);
});

test("a failed upload leaves the composer with a toast", async () => {
  const { app, replies } = await openChat();
  replies.upload = () => FAILED;
  await app.type(INPUT, "look");
  await pasteScreenshot(app);
  await app.waitFor("id:toast-item-chat-image-failed");
  expect(app.shows(NOT_UPLOADED)).toBe(true);
  expect(app.shows("id:chat-notice")).toBe(false);
  expect(app.shows(FIRST)).toBe(false);
  expect(app.value(INPUT)).toBe("look");
});

test("Send during an upload waits, then sends once and keeps what was typed since", async () => {
  const { app, sent, replies } = await openChat();
  let sentDuringUpload = -1;
  replies.upload = async () => {
    // Nothing is on its way before Send.
    expect(app.texts()).toContain(UPLOADING_ONE);
    await app.press(SEND);
    await app.press(SEND);
    expect(app.texts()).toContain(WAITS_FOR_ONE);
    await app.type(INPUT, " and then the footer");
    sentDuringUpload = sent.length;
    return uploaded("'/tmp/a.png'");
  };
  await app.type(INPUT, "fix this");
  await pasteScreenshot(app);
  await app.waitUntil(() => app.value(INPUT) === "and then the footer");
  expect(sentDuringUpload).toBe(0);
  expect(sent).toEqual([["chat-1", "'/tmp/a.png' fix this", false]]);
});

test("an upload that fails after Send calls the message off and keeps the rest", async () => {
  const { app, sent, replies } = await openChat();
  replies.upload = async (nth) => {
    if (nth !== 1) return uploaded("'/tmp/b.png'");
    await app.press(SEND);
    return FAILED;
  };
  await app.type(INPUT, "compare");
  await pick(app, [PNG, PNG]);
  await app.waitFor("Your message was not sent");
  expect(app.shows(NOT_UPLOADED)).toBe(true);
  expect(app.shows("id:toast-item-chat-image-failed")).toBe(false);
  await app.waitFor("label:Picture 1");
  expect(app.shows("Remove Picture 2")).toBe(false);
  expect(app.value(INPUT)).toBe("compare");
  expect(sent.length).toBe(0);

  await app.press(SEND);
  await app.waitUntil(() => !app.shows("id:chat-notice"));
  expect(sent).toEqual([["chat-1", "'/tmp/b.png' compare", false]]);
});

test("a failure notice stays while the next message waits for its image", async () => {
  const { app, sent, replies } = await openChat();
  replies.send = JSON.stringify({
    status: "failed",
    reason: "unavailable",
    title: "Your message was not sent",
    message: "This terminal can no longer take input.",
  });
  await app.type(INPUT, "look");
  await app.press(SEND);
  await app.waitFor("id:chat-notice");

  replies.send = SENT;
  let shownWhileWaiting = false;
  replies.upload = async () => {
    await app.press(SEND);
    shownWhileWaiting = app.shows("id:chat-notice");
    return uploaded("'/tmp/a.png'");
  };
  await pasteScreenshot(app);
  await app.waitUntil(() => sent.length === 2);
  expect(shownWhileWaiting).toBe(true);
  await app.waitUntil(() => !app.shows("id:chat-notice"));
});

test("Replace and send repeats the message with its images", async () => {
  const { app, sent, replies } = await openChat({ draftConflict: "typed in terminal" });
  replies.send = JSON.stringify({ status: "has_draft", draft: "typed in terminal" });
  await app.type(INPUT, "look");
  await pasteScreenshot(app);
  await app.waitFor("label:Picture 1");
  await app.press(SEND);
  expect(app.shows(FIRST)).toBe(true);
  expect(app.value(INPUT)).toBe("look");

  replies.send = SENT;
  await app.press("Replace and send");
  await app.waitUntil(() => !app.shows(FIRST));
  expect(sent).toEqual([
    ["chat-1", "'/tmp/1.png' look", false],
    ["chat-1", "'/tmp/1.png' look", true],
  ]);
});

test("a sent message shows image labels instead of paths", async () => {
  const { app } = await openChat({
    rows: [
      { id: "u1", kind: "message", role: "user", text: "'/tmp/a.png' '/tmp/b.png' compare" },
      { id: "u2", kind: "message", role: "user", text: "'/tmp/c.png'" },
      { id: "a1", kind: "message", role: "assistant", text: "Ready when you are" },
    ],
  });
  expect(app.texts().slice(0, 4)).toEqual(["Picture 1", "Picture 2", "compare", "Picture 1"]);
  expect(app.texts().some((text) => text.includes("/tmp/"))).toBe(false);
});

test("a message Stop hands back returns its images to the composer", async () => {
  const { app, replies, sent } = await openChat({ streaming: true, composerState: "streaming" });
  replies.stop = JSON.stringify({ status: "stopped", handedBack: "'/tmp/a.png' fix this" });
  await app.press("id:chat-composer-stop");
  await app.waitFor(FIRST);
  expect(app.value(INPUT)).toBe("fix this");
  await app.press(SEND);
  await app.waitUntil(() => sent.length === 1);
  expect(sent[0]?.[1]).toBe("'/tmp/a.png' fix this");
});
