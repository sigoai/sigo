import { createUploadTray, type UploadResult } from "@sigo/bots/client";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { ComposerImages } from "./chat-composer-images.tsx";
import {
  AGENT_IMAGES,
  useComposerImages,
  type ComposerLimits,
  type ImageDestination,
} from "./use-composer-images.ts";

beforeEach(() => {
  // jsdom has neither.
  URL.createObjectURL = () => "blob:sigo-test";
  URL.revokeObjectURL = vi.fn();
});
afterEach(cleanup);

const image = (name: string, type = "image/png") => new File(["x"], name, { type });

/** A field with only the tray in it: a drop adds files, and Send hands the images over. */
function showTray(upload: ImageDestination["upload"], limits: ComposerLimits = AGENT_IMAGES) {
  const onProblem = vi.fn();
  const waiting = createUploadTray<File>();
  waiting.connect({ upload, onLeave: onProblem });
  const onSend = vi.fn();
  const onIgnored = vi.fn();
  function Field() {
    const tray = useComposerImages(waiting, limits, onProblem);
    return (
      <div
        data-testid="field"
        onDrop={(event) => {
          if (!tray.add([...event.dataTransfer.files])) onIgnored();
        }}
      >
        <ComposerImages images={tray.images} onRemove={tray.remove} />
        <button type="button" onClick={() => void waiting.settle().then(onSend)}>
          Send
        </button>
      </div>
    );
  }
  render(<Field />);
  const drop = (...files: readonly File[]) =>
    fireEvent.drop(screen.getByTestId("field"), { dataTransfer: { files } });
  return { drop, onProblem, onSend, onIgnored };
}

test("uploads through the function it is given, and hands over what that returned", async () => {
  const upload = vi.fn(async (file: File) => ({ savedAs: `attachment-of-${file.name}` }));
  const { drop, onSend } = showTray(upload);
  drop(image("a.png"), image("b.png"));
  expect(upload.mock.calls.map(([file]) => file.name)).toEqual(["a.png", "b.png"]);
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() =>
    expect(onSend).toHaveBeenCalledWith([
      expect.objectContaining({ savedAs: "attachment-of-a.png" }),
      expect.objectContaining({ savedAs: "attachment-of-b.png" }),
    ]),
  );
});

test("a refused upload leaves with its reason, and removing an image stops its upload", async () => {
  const signals: AbortSignal[] = [];
  const upload = (file: File, signal: AbortSignal): Promise<UploadResult> => {
    signals.push(signal);
    return file.name === "bad.png"
      ? Promise.resolve({ problem: "The disk is full." })
      : new Promise(() => undefined);
  };
  const { drop, onProblem } = showTray(upload);
  drop(image("bad.png"), image("slow.png"));
  await waitFor(() => expect(onProblem).toHaveBeenCalledWith("The disk is full."));
  await screen.findByRole("group", { name: "1 image attached" });
  fireEvent.click(screen.getByRole("button", { name: "Remove image 1" }));
  expect(screen.queryByRole("group")).toBeNull();
  expect(signals[1]?.aborted).toBe(true);
});

test("takes only what the given limits allow, and says which one was passed", () => {
  const upload = vi.fn(async () => ({ savedAs: "id" }));
  const { drop, onProblem, onIgnored } = showTray(upload, {
    types: ["image/png"],
    count: { max: 2, problem: "Too many." },
  });
  drop(image("a.gif", "image/gif"));
  expect(onIgnored).toHaveBeenCalledOnce();
  expect(onProblem).not.toHaveBeenCalled();
  drop(image("a.png"));
  drop(image("b.png"), image("c.png"));
  expect(onProblem).toHaveBeenLastCalledWith("Too many.");
  expect(screen.getByRole("group", { name: "2 images attached" })).toBeInTheDocument();
  expect(upload).toHaveBeenCalledTimes(2);
  // The files were for the tray, though it did not take all of them.
  expect(onIgnored).toHaveBeenCalledOnce();
});

test("a message does not go without an image that was refused while it waited", async () => {
  let refuse: (result: UploadResult) => void = () => undefined;
  const upload = () => new Promise<UploadResult>((resolve) => (refuse = resolve));
  const { drop, onSend } = showTray(upload);
  drop(image("a.png"));
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  refuse({ problem: "The disk is full." });
  await waitFor(() => expect(onSend).toHaveBeenCalledWith("unsaved"));
});
