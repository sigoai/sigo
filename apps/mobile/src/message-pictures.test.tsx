import { createUploadTray } from "@sigo/bots/client";
import * as Clipboard from "expo-clipboard";
import * as DocumentPicker from "expo-document-picker";
import { ImageManipulator } from "expo-image-manipulator";
import * as ImagePicker from "expo-image-picker";
import { act, useEffect, type ReactNode } from "react";
import { ActionSheetIOS } from "react-native";
import { createRoot } from "test-renderer";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { useMessagePictures, type PictureLimits } from "./message-pictures.tsx";
import type { PickedPicture, PictureForm } from "./picture-sources.ts";
import { disk } from "./test/expo-files.ts";

vi.mock("react-native", () => ({
  ActionSheetIOS: { showActionSheetWithOptions: vi.fn() },
  Platform: { OS: "ios" },
}));
vi.mock("./ui/index.ts", () => ({
  ChoiceSheet: "ChoiceSheet",
  Sheet: "Sheet",
  useSheet: () => ({ present: vi.fn(), confirm: vi.fn() }),
}));

const LIBRARY = 0;
const CAMERA = 1;
const PASTE = 2;
const FILE = 3;

let field: ReturnType<typeof useMessagePictures>;

function Field(props: Parameters<typeof useMessagePictures>[0]): ReactNode {
  const pictures = useMessagePictures(props);
  useEffect(() => {
    field = pictures;
  });
  return null;
}

/** A message field, and what it has uploaded. */
function show(form: PictureForm, limits: PictureLimits) {
  const tray = createUploadTray<PickedPicture>();
  const uploaded: (Pick<PickedPicture, "name" | "mediaType"> & { bytes: number[] })[] = [];
  tray.connect({
    async upload({ name, mediaType, read }, _, id) {
      uploaded.push({ name, mediaType, bytes: [...(await read())] });
      return { savedAs: id };
    },
  });
  act(() => createRoot().render(<Field tray={tray} form={form} limits={limits} />));
  return uploaded;
}

async function add(way: number) {
  vi.mocked(ActionSheetIOS.showActionSheetWithOptions).mockImplementation((_, chosen) =>
    chosen(way),
  );
  await act(async () => field.add());
}

function libraryHas(...assets: readonly Partial<ImagePicker.ImagePickerAsset>[]) {
  vi.mocked(ImagePicker.launchImageLibraryAsync).mockResolvedValueOnce({
    canceled: false,
    assets,
  } as never);
}

const PER_CHAT = {
  count: { max: 2, problem: "Too many." },
  size: { max: 3, problem: "Too large." },
};
const PER_BOT = { count: { max: 10, problem: "Too many." }, size: { max: 3 } };
const small = { uri: "file:///small.jpg", base64: "/9j/" };
const large = { uri: "file:///large.jpg", base64: "/9j//9j/" };

beforeEach(() => disk.clear());
afterEach(() => void vi.clearAllMocks());

test("a picture for a chat with an agent is made a JPEG on the way in", async () => {
  const uploaded = show("jpeg", PER_CHAT);
  libraryHas(small);
  await add(LIBRARY);
  expect(ImagePicker.launchImageLibraryAsync).toHaveBeenCalledWith(
    expect.objectContaining({ quality: 0.9, base64: true }),
  );
  expect(uploaded).toEqual([{ name: "", mediaType: "image/jpeg", bytes: [255, 216, 255] }]);
});

test("takes only what the given limits allow, and says which one was passed", async () => {
  const uploaded = show("jpeg", PER_CHAT);
  libraryHas(large);
  await add(LIBRARY);
  expect(field.problem).toBe("Too large.");
  expect(field.items).toEqual([]);
  libraryHas(small, small);
  await add(LIBRARY);
  expect(ImagePicker.launchImageLibraryAsync).toHaveBeenLastCalledWith(
    expect.objectContaining({ selectionLimit: 2 }),
  );
  await add(LIBRARY);
  expect(field.problem).toBe("Too many.");
  expect(uploaded).toHaveLength(2);
});

test("more than there is room for are left out, also when the system lets the person choose them", async () => {
  show("jpeg", PER_CHAT);
  libraryHas(small, small, small);
  await add(LIBRARY);
  expect(field.problem).toBe("Too many.");
  expect(field.items).toHaveLength(2);
});

test("the original of a picture is uploaded as it is, with its name", async () => {
  const uploaded = show("original", PER_BOT);
  disk.set("file:///cache/1.png", new Uint8Array([137, 80, 78, 71]));
  libraryHas({
    uri: "file:///cache/1.png",
    fileName: "IMG_1.png",
    mimeType: "image/png",
    fileSize: 4,
  });
  await add(LIBRARY);
  expect(ImagePicker.launchImageLibraryAsync).toHaveBeenCalledWith(
    expect.objectContaining({ quality: 1, preferredAssetRepresentationMode: "current" }),
  );
  await vi.waitFor(() =>
    expect(uploaded).toEqual([
      { name: "IMG_1.png", mediaType: "image/png", bytes: [137, 80, 78, 71] },
    ]),
  );
  // It is over the limit, and its destination says so in its place.
  expect(field.problem).toBe("");
});

test("a photo in a form that no computer takes becomes a JPEG of the same size", async () => {
  const uploaded = show("original", PER_BOT);
  vi.mocked(ImageManipulator.manipulate).mockReturnValueOnce({
    renderAsync: async () => ({
      saveAsync: async () => {
        disk.set("file:///cache/made.jpg", new Uint8Array([255, 216]));
        return { uri: "file:///cache/made.jpg" };
      },
    }),
  } as never);
  libraryHas({ uri: "file:///cache/2.heic", fileName: "IMG_2.HEIC", mimeType: "image/heic" });
  await add(LIBRARY);
  await vi.waitFor(() =>
    expect(uploaded).toEqual([{ name: "IMG_2.jpg", mediaType: "image/jpeg", bytes: [255, 216] }]),
  );
  expect(ImageManipulator.manipulate).toHaveBeenCalledExactlyOnceWith("file:///cache/2.heic");
  expect(disk.size).toBe(0);
});

test("a photo from the camera goes without the name that the system made up", async () => {
  const uploaded = show("original", PER_BOT);
  disk.set("file:///cache/8F2C.jpg", new Uint8Array([255, 216]));
  vi.mocked(ImagePicker.launchCameraAsync).mockResolvedValueOnce({
    canceled: false,
    assets: [{ uri: "file:///cache/8F2C.jpg", fileName: "8F2C.jpg", mimeType: "image/jpeg" }],
  } as never);
  await add(CAMERA);
  await vi.waitFor(() =>
    expect(uploaded).toEqual([{ name: "", mediaType: "image/jpeg", bytes: [255, 216] }]),
  );
});

test("a file goes as it is with its name, also a photo that the library would convert", async () => {
  const uploaded = show("original", PER_BOT);
  disk.set("content://downloads/31", new Uint8Array([104, 105]));
  disk.set("content://downloads/32", new Uint8Array([0, 1]));
  vi.mocked(DocumentPicker.getDocumentAsync).mockResolvedValueOnce({
    canceled: false,
    assets: [
      { uri: "content://downloads/31", name: "app.log", size: 2, lastModified: 0 },
      { uri: "content://downloads/32", name: "a.heic", mimeType: "image/heic", lastModified: 0 },
    ],
  });
  await add(FILE);
  await vi.waitFor(() =>
    expect(uploaded).toEqual([
      { name: "app.log", mediaType: "application/octet-stream", bytes: [104, 105] },
      { name: "a.heic", mediaType: "image/heic", bytes: [0, 1] },
    ]),
  );
  expect(ImageManipulator.manipulate).not.toHaveBeenCalled();
});

test("a way that was chosen already is not asked for again, and keeps the limits", async () => {
  show("jpeg", PER_CHAT);
  libraryHas(small, small);
  await act(async () => field.add("library"));
  expect(field.items).toHaveLength(2);
  await act(async () => field.add("library"));
  expect(field.problem).toBe("Too many.");
  expect(ImagePicker.launchImageLibraryAsync).toHaveBeenCalledOnce();
  expect(ActionSheetIOS.showActionSheetWithOptions).not.toHaveBeenCalled();
});

test("a chat with an agent offers no files, and a panel that fails says so", async () => {
  show("jpeg", PER_CHAT);
  await add(FILE);
  const offered = () => vi.mocked(ActionSheetIOS.showActionSheetWithOptions).mock.lastCall?.[0];
  expect(offered()?.options).toEqual(["Photo library", "Take a photo", "Paste picture", "Cancel"]);
  show("original", PER_BOT);
  vi.mocked(DocumentPicker.getDocumentAsync).mockRejectedValueOnce(new Error("No panel"));
  await add(FILE);
  expect(offered()?.options).toContain("Choose a file");
  expect(field.problem).toBe("The file could not be added. Try again.");
});

test("a pasted picture is a PNG, unless only a JPEG of it fits", async () => {
  const uploaded = show("original", PER_BOT);
  const paste = vi.mocked(Clipboard.getImageAsync);
  paste.mockResolvedValueOnce({ data: "data:image/png;base64,iV\nA=\n" } as never);
  await add(PASTE);
  // Android breaks it into lines.
  expect(field.items[0]?.picked).toMatchObject({ uri: "data:image/png;base64,iVA=", size: 2 });
  paste
    .mockResolvedValueOnce({ data: "data:image/png;base64,iVBORw0K" } as never)
    .mockResolvedValueOnce({ data: "data:image/jpeg;base64,/9j/" } as never);
  await add(PASTE);
  await vi.waitFor(() =>
    expect(uploaded).toEqual([
      { name: "", mediaType: "image/png", bytes: [137, 80] },
      { name: "", mediaType: "image/jpeg", bytes: [255, 216, 255] },
    ]),
  );
});
