import * as ImagePicker from "expo-image-picker";
import { act, useEffect, type ReactNode } from "react";
import { ActionSheetIOS } from "react-native";
import { createRoot } from "test-renderer";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import {
  useMessagePictures,
  type PictureDestination,
  type PictureUploadResult,
} from "./message-pictures.tsx";

vi.mock("react-native", () => ({
  ActionSheetIOS: { showActionSheetWithOptions: vi.fn() },
  Platform: { OS: "ios" },
}));
vi.mock("expo-clipboard", () => ({ getImageAsync: vi.fn() }));
vi.mock("expo-image-picker", () => ({ launchImageLibraryAsync: vi.fn() }));
vi.mock("./ui/index.ts", () => ({
  ChoiceSheet: "ChoiceSheet",
  Sheet: "Sheet",
  useSheet: () => ({ present: vi.fn(), confirm: vi.fn() }),
}));

let tray: ReturnType<typeof useMessagePictures>["pictures"];

function Tray({ destination }: { readonly destination: PictureDestination }): ReactNode {
  const { pictures } = useMessagePictures({ destination, enabled: true, accessSignal: undefined });
  useEffect(() => {
    tray = pictures;
  });
  return null;
}

function show(destination: PictureDestination) {
  const root = createRoot();
  const draw = (next: PictureDestination) => act(() => root.render(<Tray destination={next} />));
  draw(destination);
  return draw;
}

/** Adds these pictures from the photo library. */
async function pick(...pictures: readonly { readonly uri: string; readonly base64: string }[]) {
  vi.mocked(ImagePicker.launchImageLibraryAsync).mockResolvedValueOnce({
    canceled: false,
    assets: pictures,
  } as never);
  await act(async () => tray?.add());
}

const limits = {
  count: { max: 2, problem: "Too many." },
  size: { max: 3, problem: "Too large." },
};
const small = { uri: "file:///small.jpg", base64: "/9j/" };
const large = { uri: "file:///large.jpg", base64: "/9j//9j/" };

beforeEach(() => {
  vi.mocked(ActionSheetIOS.showActionSheetWithOptions).mockImplementation((_, chosen) => chosen(0));
});
afterEach(() => void vi.resetAllMocks());

test("uploads through the function it is given, and keeps what that returned", async () => {
  const upload = vi.fn(async (): Promise<PictureUploadResult> => ({ savedAs: "attachment-1" }));
  show({ owner: {}, upload, limits });
  await pick(small);
  expect(upload).toHaveBeenCalledWith(
    { ...small, mediaType: "image/jpeg" },
    expect.any(AbortSignal),
  );
  expect(tray?.items).toMatchObject([{ uri: small.uri, savedAs: "attachment-1" }]);

  upload.mockResolvedValueOnce({ problem: "The disk is full." });
  await pick(small);
  expect(tray?.problem).toBe("The disk is full.");
  expect(tray?.items[1]).toMatchObject({ failed: true });
});

test("takes only what the given limits allow, and says which one was passed", async () => {
  const upload = vi.fn(async () => ({ savedAs: "id" }));
  show({ owner: {}, upload, limits });
  await pick(large);
  expect(tray?.problem).toBe("Too large.");
  expect(tray?.items).toEqual([]);
  await pick(small, small);
  expect(ImagePicker.launchImageLibraryAsync).toHaveBeenLastCalledWith(
    expect.objectContaining({ selectionLimit: 2 }),
  );
  await act(async () => tray?.add());
  expect(tray?.problem).toBe("Too many.");
  expect(upload).toHaveBeenCalledTimes(2);
});

test("uploads stop when their conversation is replaced, not when the screen draws again", async () => {
  const signals: AbortSignal[] = [];
  const upload = (_: unknown, signal: AbortSignal) => {
    signals.push(signal);
    return new Promise<PictureUploadResult>(() => undefined);
  };
  const owner = {};
  const draw = show({ owner, upload, limits });
  await pick(small);
  draw({ owner, upload, limits });
  expect(signals[0]?.aborted).toBe(false);
  draw({ owner: {}, upload, limits });
  expect(signals[0]?.aborted).toBe(true);
});
