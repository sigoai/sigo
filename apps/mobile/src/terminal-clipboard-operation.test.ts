import { expect, it, vi } from "vitest";

vi.mock("./terminal-system-paste.tsx", () => ({}));

import { startTerminalClipboard } from "./terminal-clipboard-operation.ts";

function operation() {
  const handlers = { report: vi.fn(), onText: vi.fn(), onPicture: vi.fn() };
  return { ...handlers, clipboard: startTerminalClipboard(handlers) };
}

it("puts text into the draft and a picture beside it, once", async () => {
  const text = operation();
  await text.clipboard.complete({ kind: "text", text: "pnpm test" });
  await text.clipboard.complete({ kind: "text", text: "again" });
  expect(text.onText).toHaveBeenCalledExactlyOnceWith("pnpm test");

  const image = operation();
  const picture = { kind: "image", type: "image/png", data: "AAEC" } as const;
  await image.clipboard.complete(picture);
  expect(image.onPicture).toHaveBeenCalledExactlyOnceWith(picture);
  expect(image.onText).not.toHaveBeenCalled();
});

it("says why nothing was pasted", async () => {
  const { clipboard, report } = operation();
  await clipboard.complete({ kind: "too-large" });
  expect(report).toHaveBeenCalledExactlyOnceWith(
    "Could not upload image. A single image cannot exceed 8 MiB.",
  );
});

it("a cancelled read brings nothing in", async () => {
  const { clipboard, onText } = operation();
  clipboard.cancel();
  await clipboard.complete({ kind: "text", text: "late" });
  expect(onText).not.toHaveBeenCalled();
  expect(clipboard.signal.aborted).toBe(true);
});
