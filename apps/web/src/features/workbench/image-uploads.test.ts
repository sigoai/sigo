// @vitest-environment node
import type { ControlState, TerminalAction } from "@sigo/terminal-engine/bindings";
import { terminalImageNotice } from "@sigo/terminals/client";
import { MAX_TERMINAL_IMAGE_BYTES, TERMINAL_IMAGE_CHUNK_BYTES } from "@sigo/terminals/contract";
import { expect, test, vi } from "vitest";

import { ImageUploads, type ImageUploadState } from "./image-uploads.ts";
import type { ImageAction } from "./terminal-port.ts";

type Chunk = Extract<ImageAction, { kind: "image" }>;

const png = (size: number, type = "image/png") =>
  new File([Uint8Array.from({ length: size }, (_, at) => at % 251)], "a.png", { type });

function setup(state: ControlState = { kind: "controlled", epoch: 3 }) {
  let seq = 0;
  const machine = {
    state,
    take: (): TerminalAction[] => {
      if (machine.state.kind === "observing") machine.state = { kind: "taking" };
      return [];
    },
    imageChunkReady(): TerminalAction[] {
      if (machine.state.kind !== "controlled") return [];
      seq += 1;
      return [{ kind: "imageChunk", epoch: machine.state.epoch, seq }];
    },
  };
  const sent: ImageAction[] = [];
  const typed: string[] = [];
  let connected = true;
  let shown: ImageUploadState = { imageUpload: undefined, imageNotice: undefined };
  const uploads = new ImageUploads({
    machine,
    send() {},
    transmit: (action) => sent.push(action),
    type: (bytes) => typed.push(new TextDecoder().decode(bytes)),
    connected: () => connected,
    changed: (change) => {
      shown = { ...shown, ...change };
    },
  });
  const chunks = () => sent.filter((action): action is Chunk => action.kind === "image");
  return {
    machine,
    uploads,
    sent,
    typed,
    chunks,
    shown: () => shown,
    paste: (...files: File[]) => uploads.add(files, "clipboard"),
    disconnect: () => {
      connected = false;
    },
    /** The computer confirms every chunk of the image that is sent now. */
    async finish(pasteId: number) {
      await vi.waitFor(() => {
        for (const chunk of chunks()) uploads.receipt(chunk.seq, true);
        expect(chunks().findLast((chunk) => chunk.pasteId === pasteId)?.last).toBe(true);
      });
      uploads.result(pasteId, "done");
    },
  };
}

test("an image goes out in confirmed steps, whole and in order", async () => {
  const { uploads, chunks, shown, paste } = setup();
  const file = png(TERMINAL_IMAGE_CHUNK_BYTES * 6 + 5);
  paste(file);
  expect(shown().imageUpload).toEqual({ current: 1, count: 1 });
  await vi.waitFor(() => expect(chunks()).toHaveLength(4));
  uploads.receipt(1, true);
  expect(chunks()).toHaveLength(5);
  for (const seq of [2, 3, 4, 5]) uploads.receipt(seq, true);

  expect(chunks().map(({ seq }) => seq)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  expect(chunks().map(({ last }) => last)).toEqual([...Array(6).fill(false), true]);
  expect(Buffer.concat(chunks().map(({ data }) => data))).toEqual(
    Buffer.from(await file.arrayBuffer()),
  );
  uploads.result(1, "done");
  expect(shown()).toEqual({ imageUpload: undefined, imageNotice: undefined });
});

test("an image pasted while Observing waits for control, and is not sent without it", async () => {
  const granted = setup({ kind: "observing" });
  granted.paste(png(10));
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(granted.chunks()).toEqual([]);
  granted.machine.state = { kind: "controlled", epoch: 8 };
  granted.uploads.control();
  expect(granted.chunks()).toMatchObject([{ epoch: 8, last: true }]);

  const refused = setup({ kind: "observing" });
  refused.paste(png(10));
  refused.machine.state = { kind: "observing", holder: "iPhone" };
  refused.uploads.control();
  expect(refused.shown().imageNotice).toBe(terminalImageNotice.controlLost);
  refused.machine.state = { kind: "controlled", epoch: 9 };
  refused.uploads.control();
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(refused.chunks()).toEqual([]);
});

test("several images go one after another with a space between their paths", async () => {
  const { typed, shown, finish, paste, chunks, uploads } = setup();
  paste(png(10), png(20));
  expect(shown().imageUpload).toEqual({ current: 1, count: 2 });
  await finish(1);
  expect(shown().imageUpload).toEqual({ current: 2, count: 2 });
  await finish(2);
  expect(chunks().map(({ total }) => total)).toEqual([10, 20]);
  expect(typed).toEqual([" "]);
  expect(shown().imageUpload).toBeUndefined();

  uploads.add([png(5)], "drop");
  await finish(3);
  expect(typed).toEqual([" ", " "]);
});

test("files that cannot go say why, and the good ones still go", async () => {
  const { shown, finish, paste } = setup();
  for (const [file, notice] of [
    [png(MAX_TERMINAL_IMAGE_BYTES + 1), terminalImageNotice.tooLarge],
    [png(0), terminalImageNotice.empty],
    [png(3, "image/tiff"), terminalImageNotice.invalid],
    [png(3, "text/plain"), terminalImageNotice.otherFile],
  ] as const) {
    paste(file);
    expect(shown()).toEqual({ imageUpload: undefined, imageNotice: notice });
  }
  paste(png(3, "text/plain"), png(4));
  await finish(1);
  expect(shown().imageNotice).toBe(terminalImageNotice.otherFile);
});

test("an upload that is cut off says whether its path may have arrived", async () => {
  const whole = setup();
  whole.paste(png(10));
  await vi.waitFor(() => expect(whole.chunks()).toHaveLength(1));
  whole.uploads.lost();
  expect(whole.shown().imageNotice).toBe(terminalImageNotice.unknown);

  const large = TERMINAL_IMAGE_CHUNK_BYTES * 9;
  for (const [end, notice] of [
    ["lost", terminalImageNotice.lost],
    ["hidden", terminalImageNotice.hidden],
    ["control", terminalImageNotice.controlLost],
  ] as const) {
    const cut = setup();
    cut.paste(png(large), png(10));
    await vi.waitFor(() => expect(cut.chunks()).toHaveLength(4));
    cut.machine.state = { kind: "observing" };
    cut.uploads[end]();
    expect(cut.shown()).toEqual({ imageUpload: undefined, imageNotice: notice });
    // The rest never goes out later, not even with new control.
    cut.machine.state = { kind: "controlled", epoch: 4 };
    cut.uploads.control();
    cut.uploads.receipt(1, true);
    expect(cut.chunks()).toHaveLength(4);
  }
});

test("a new epoch never continues an upload", async () => {
  const { machine, uploads, chunks, shown, paste } = setup();
  paste(png(TERMINAL_IMAGE_CHUNK_BYTES * 9));
  await vi.waitFor(() => expect(chunks()).toHaveLength(4));
  machine.state = { kind: "controlled", epoch: 4 };
  uploads.control();
  expect(shown().imageNotice).toBe(terminalImageNotice.controlLost);
  expect(chunks()).toHaveLength(4);
});

test("an image pasted without a connection is not kept for later", async () => {
  const { shown, chunks, paste, disconnect } = setup();
  disconnect();
  paste(png(10));
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(shown()).toEqual({ imageUpload: undefined, imageNotice: terminalImageNotice.unavailable });
  expect(chunks()).toEqual([]);
});

test("Cancel tells the computer and shows nothing more", async () => {
  const { uploads, sent, chunks, shown, paste } = setup();
  paste(png(TERMINAL_IMAGE_CHUNK_BYTES * 9), png(10));
  await vi.waitFor(() => expect(chunks()).toHaveLength(4));
  uploads.cancel();
  expect(sent.at(-1)).toEqual({ kind: "paste_cancel", pasteId: 1 });
  uploads.result(1, "rejected");
  expect(shown()).toEqual({ imageUpload: undefined, imageNotice: undefined });
});

test("the computer's refusal has its reason", async () => {
  for (const [result, notice] of [
    ["invalid", terminalImageNotice.invalid],
    ["failed", terminalImageNotice.failed],
    ["path_invalid", terminalImageNotice.pathInvalid],
    ["rejected", terminalImageNotice.controlLost],
  ] as const) {
    const { uploads, chunks, shown, paste } = setup();
    paste(png(10));
    await vi.waitFor(() => expect(chunks()).toHaveLength(1));
    uploads.result(1, result);
    expect(shown()).toEqual({ imageUpload: undefined, imageNotice: notice });
  }
});
