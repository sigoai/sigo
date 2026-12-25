import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { followImageDrop } from "./image-drop.ts";

let host: HTMLElement;
let input: HTMLTextAreaElement;
let abort: AbortController;
const over = vi.fn<(over: boolean) => void>();
const dropped = vi.fn<(files: readonly File[]) => void>();

beforeEach(() => {
  vi.resetAllMocks();
  host = document.createElement("div");
  input = document.createElement("textarea");
  document.body.replaceChildren(host, input);
  abort = new AbortController();
  followImageDrop({ host, input }, abort.signal, { over, dropped });
});
afterEach(() => abort.abort());

function drag(kind: string, target: EventTarget, files: File[], types = ["Files"]) {
  const dataTransfer = { types, files, dropEffect: "move" };
  const event = new Event(kind, { bubbles: true, cancelable: true });
  target.dispatchEvent(Object.assign(event, { dataTransfer }));
  return { prevented: event.defaultPrevented, effect: dataTransfer.dropEffect };
}

test("a terminal takes dropped files, and the browser opens none anywhere on the page", () => {
  const file = new File(["i"], "a.png", { type: "image/png" });
  expect(drag("dragover", host, [])).toEqual({ prevented: true, effect: "copy" });
  expect(over).toHaveBeenLastCalledWith(true);
  expect(drag("drop", host, [file]).prevented).toBe(true);
  expect(over).toHaveBeenLastCalledWith(false);
  expect(dropped.mock.calls).toEqual([[[file]]]);
  expect(document.activeElement).toBe(input);

  expect(drag("dragover", document.body, [])).toEqual({ prevented: true, effect: "none" });
  expect(drag("drop", document.body, [file]).prevented).toBe(true);
  expect(dropped).toHaveBeenCalledTimes(1);
});

test("a drag that brings no files is left alone", () => {
  expect(drag("dragover", host, [], ["text/plain"])).toEqual({ prevented: false, effect: "move" });
  expect(over).not.toHaveBeenCalled();
});
