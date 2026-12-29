import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { ComposerImages } from "./chat-composer-images.tsx";
import {
  useComposerImages,
  type ImageDestination,
  type ImageUploadResult,
} from "./use-composer-images.ts";

beforeEach(() => {
  // jsdom has neither.
  URL.createObjectURL = () => "blob:sigo-test";
  URL.revokeObjectURL = vi.fn();
});
afterEach(cleanup);

const leaves = { unsaved: "leaves", reachable: true } as const;
const image = (name: string, size = 1, type = "image/png") =>
  new File(["x".repeat(size)], name, { type });

/** A field with only the tray in it: a drop adds files, and Send hands the images over. */
function showTray(destination: ImageDestination) {
  const onProblem = vi.fn();
  const onSend = vi.fn();
  const onIgnored = vi.fn();
  function Field() {
    const tray = useComposerImages(destination, [], onProblem);
    return (
      <div
        data-testid="field"
        onDrop={(event) => {
          if (!tray.add([...event.dataTransfer.files])) onIgnored();
        }}
      >
        <ComposerImages images={tray.images} onRemove={tray.remove} />
        <button type="button" onClick={() => void tray.settle().then(onSend)}>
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
  const { drop, onSend } = showTray({ ...leaves, upload, limits: { types: ["image/png"] } });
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
  const upload = (file: File, signal: AbortSignal): Promise<ImageUploadResult> => {
    signals.push(signal);
    return file.name === "bad.png"
      ? Promise.resolve({ problem: "The disk is full." })
      : new Promise(() => undefined);
  };
  const { drop, onProblem } = showTray({ ...leaves, upload, limits: { types: ["image/png"] } });
  drop(image("bad.png"), image("slow.png"));
  await waitFor(() => expect(onProblem).toHaveBeenCalledWith("The disk is full."));
  await screen.findByRole("group", { name: "1 image attached" });
  fireEvent.click(screen.getByRole("button", { name: "Remove image 1" }));
  expect(screen.queryByRole("group")).toBeNull();
  expect(signals[1]?.aborted).toBe(true);
});

test("takes only what the given limits allow, and says which one was passed", () => {
  const upload = vi.fn(async () => ({ savedAs: "id" }));
  const { drop, onProblem, onIgnored } = showTray({
    ...leaves,
    upload,
    limits: {
      types: ["image/png"],
      size: { max: 4, problem: "Too large." },
      count: { max: 2, problem: "Too many." },
    },
  });
  drop(image("a.gif", 1, "image/gif"));
  expect(onIgnored).toHaveBeenCalledOnce();
  expect(onProblem).not.toHaveBeenCalled();
  drop(image("large.png", 5), image("fits.png", 4));
  expect(onProblem).toHaveBeenLastCalledWith("Too large.");
  drop(image("b.png"), image("c.png"));
  expect(onProblem).toHaveBeenLastCalledWith("Too many.");
  expect(screen.getByRole("group", { name: "2 images attached" })).toBeInTheDocument();
  expect(upload).toHaveBeenCalledTimes(2);
  // The files were for the tray, though it did not take all of them.
  expect(onIgnored).toHaveBeenCalledOnce();
});

test("a message does not go without an image that was refused while it waited", async () => {
  let refuse: (result: ImageUploadResult) => void = () => undefined;
  const upload = () => new Promise<ImageUploadResult>((resolve) => (refuse = resolve));
  const { drop, onSend } = showTray({ ...leaves, upload, limits: { types: ["image/png"] } });
  drop(image("a.png"));
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  refuse({ problem: "The disk is full." });
  await waitFor(() => expect(onSend).toHaveBeenCalledWith("unsaved"));
});
