import { expect, test, vi } from "vitest";

import { createUploadTray, type UploadDestination, type UploadResult } from "./upload-tray.ts";

interface Picked {
  readonly name: string;
}
const picked = (name: string): Picked => ({ name });
const FAILED = { problem: "Not added.", again: true };

/** Answers each upload when the test says so. */
function computer() {
  const uploads: {
    readonly name: string;
    readonly id: string;
    readonly signal: AbortSignal;
    readonly answer: (result: UploadResult) => Promise<void>;
  }[] = [];
  const discard = vi.fn();
  const destination: UploadDestination<Picked> = {
    discard,
    upload: ({ name }, signal, id) =>
      new Promise((resolve) =>
        uploads.push({
          name,
          id,
          signal,
          async answer(result) {
            resolve(result);
            // The tray takes the answer in the next turn of the event loop at the latest.
            await new Promise((done) => setTimeout(done));
          },
        }),
      ),
  };
  return { uploads, discard, destination };
}

function trayOf(destination?: UploadDestination<Picked>) {
  const tray = createUploadTray<Picked>();
  tray.connect(destination);
  const states = () => tray.items.getState().map(({ picked: { name }, state }) => [name, state]);
  return { ...tray, states };
}

test("a failed item stays with its reason, can be tried again as the same one, and holds back no other", async () => {
  const { uploads, destination } = computer();
  const tray = trayOf(destination);
  tray.add([picked("a"), picked("b")]);
  await uploads[0]?.answer(FAILED);
  await uploads[1]?.answer({ savedAs: "att_b" });
  expect(tray.items.getState()[0]).toMatchObject(FAILED);
  tray.retry(uploads[0]?.id ?? "");
  expect(uploads[2]).toMatchObject({ name: "a", id: uploads[0]?.id });
  await uploads[2]?.answer(FAILED);
  await expect(tray.settle()).resolves.toMatchObject([{ savedAs: "att_b" }]);
  expect(tray.states()).toEqual([["a", "unsaved"]]);
});

test("one that no other try can help is not uploaded again", async () => {
  const { uploads, destination } = computer();
  const tray = trayOf(destination);
  tray.add([picked("a")]);
  await uploads[0]?.answer({ problem: "This is over 20 MB. Choose a smaller one.", again: false });
  tray.retry(uploads[0]?.id ?? "");
  tray.retryAll();
  expect(uploads).toHaveLength(1);
});

test("a message waits for its items, without one that is taken out or added meanwhile", async () => {
  const { uploads, discard, destination } = computer();
  const tray = trayOf(destination);
  tray.add([picked("a"), picked("b")]);
  const sent = vi.fn();
  const batch = tray.settle();
  void batch.then(sent);
  tray.add([picked("c")]);
  tray.remove(uploads[1]?.id ?? "");
  expect(uploads[1]?.signal.reason).toBe("taken_out");
  await new Promise((done) => setTimeout(done));
  expect(sent).not.toHaveBeenCalled();
  await uploads[0]?.answer({ savedAs: "att_a" });
  await expect(batch).resolves.toMatchObject([{ savedAs: "att_a" }]);
  expect(tray.states()).toEqual([["c", "uploading"]]);
  expect(discard).not.toHaveBeenCalled();
});

test("one that is taken out after it was saved is deleted there", async () => {
  const { uploads, discard, destination } = computer();
  const tray = trayOf(destination);
  tray.add([picked("a")]);
  await uploads[0]?.answer({ savedAs: "att_a" });
  tray.remove(uploads[0]?.id ?? "");
  expect(discard).toHaveBeenCalledExactlyOnceWith("att_a");
  expect(tray.states()).toEqual([]);
});

test("items wait while the computer is away, also when it goes in the middle of an upload", async () => {
  const { uploads, destination } = computer();
  const tray = trayOf();
  tray.add([picked("a")]);
  expect(uploads).toHaveLength(0);
  await expect(tray.settle()).resolves.toBe("left");
  tray.connect(destination);
  expect(uploads).toHaveLength(1);
  const waiting = tray.settle();
  tray.connect(undefined);
  await expect(waiting).resolves.toBe("left");
  expect(uploads[0]?.signal.reason).toBe("left");
  expect(tray.states()).toEqual([["a", "uploading"]]);
  tray.connect(destination);
  await uploads[1]?.answer({ savedAs: "att_a" });
  expect(tray.states()).toEqual([["a", "saved"]]);
});

test("items of a message that did not go come back first, and upload anew when they are gone there", async () => {
  const { uploads, destination } = computer();
  const tray = trayOf(destination);
  tray.add([picked("a")]);
  await uploads[0]?.answer({ savedAs: "att_a" });
  const batch = await tray.settle();
  if (typeof batch === "string") throw new Error("the computer is there");
  tray.add([picked("b")]);
  tray.restore(batch);
  expect(tray.states()).toEqual([
    ["a", "saved"],
    ["b", "uploading"],
  ]);
  tray.clear();
  expect(uploads[1]?.signal.aborted).toBe(true);
  tray.restore(batch, true);
  expect(uploads[2]?.name).toBe("a");
  expect(uploads[2]?.id).not.toBe(uploads[0]?.id);
});

test("only one message waits for the items at a time", async () => {
  const { uploads, destination } = computer();
  const tray = trayOf(destination);
  tray.add([picked("a")]);
  const first = tray.settle();
  expect(tray.waiting.getState()).toBe(true);
  await expect(tray.settle()).resolves.toBe("left");
  await uploads[0]?.answer({ savedAs: "att_a" });
  await expect(first).resolves.toHaveLength(1);
  expect(tray.waiting.getState()).toBe(false);
});

test("where one that fails leaves, its reason is told, and the message keeps all the others", async () => {
  const { uploads, destination } = computer();
  const onLeave = vi.fn();
  const tray = trayOf({ ...destination, onLeave });
  tray.add([picked("a"), picked("b")]);
  const message = tray.settle();
  await uploads[0]?.answer({ savedAs: "att_a" });
  await uploads[1]?.answer(FAILED);
  await expect(message).resolves.toBe("unsaved");
  expect(onLeave).toHaveBeenCalledExactlyOnceWith("Not added.");
  expect(tray.states()).toEqual([["a", "saved"]]);
});

test("one that is refused is never uploaded and stays with its reason", async () => {
  const { uploads, destination } = computer();
  const tray = trayOf(destination);
  tray.add([picked("a"), picked("b")], ({ name }) =>
    name === "a" ? { problem: "This is over 20 MB. Choose a smaller one." } : undefined,
  );
  expect(uploads.map(({ name }) => name)).toEqual(["b"]);
  expect(tray.states()).toEqual([
    ["a", "unsaved"],
    ["b", "uploading"],
  ]);
});

test("words alone go also while there is no computer to upload to", async () => {
  await expect(trayOf().settle()).resolves.toEqual([]);
});
