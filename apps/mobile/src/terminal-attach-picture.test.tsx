import * as ImagePicker from "expo-image-picker";
import { act, useEffect } from "react";
import { createRoot } from "test-renderer";
import { beforeEach, expect, it, vi } from "vitest";

import { useAttachPicture } from "./terminal-attach-picture.ts";

vi.mock("./terminal-system-paste.tsx", () => ({}));
const { manipulate, saveAsync } = vi.hoisted(() => ({ manipulate: vi.fn(), saveAsync: vi.fn() }));
vi.mock("expo-image-manipulator", () => ({
  ImageManipulator: { manipulate },
  SaveFormat: { JPEG: "jpeg" },
}));
vi.mock("expo-image-picker", () => ({
  requestCameraPermissionsAsync: vi.fn(),
  launchCameraAsync: vi.fn(),
  launchImageLibraryAsync: vi.fn(),
}));

const picked = { canceled: false, assets: [{ uri: "file:///original.heic" }] } as never;
const saves = (base64: string) => saveAsync.mockResolvedValueOnce({ uri: "file:///a.jpg", base64 });
const addPicture = vi.fn();
const onNotice = vi.fn();
let attach: ReturnType<typeof useAttachPicture>;

function Probe() {
  const next = useAttachPicture({ addPicture, onNotice });
  useEffect(() => {
    attach = next;
  });
  return null;
}

beforeEach(() => {
  vi.resetAllMocks();
  manipulate.mockReturnValue({ renderAsync: async () => ({ saveAsync }) });
  act(() => createRoot().render(<Probe />));
});

it("adds a picture from the library or the camera, made small enough to upload", async () => {
  vi.mocked(ImagePicker.launchImageLibraryAsync).mockResolvedValue(picked);
  saves("aW1n");
  await attach("library");
  vi.mocked(ImagePicker.requestCameraPermissionsAsync).mockResolvedValue({
    granted: true,
  } as never);
  vi.mocked(ImagePicker.launchCameraAsync).mockResolvedValue(picked);
  saves("Y2Ft");
  await attach("camera");
  expect(manipulate).toHaveBeenCalledWith("file:///original.heic", {
    maxWidth: 2560,
    maxHeight: 2560,
  });
  expect(addPicture.mock.calls).toEqual([
    [{ uri: "file:///a.jpg", type: "image/jpeg", data: "aW1n" }],
    [{ uri: "file:///a.jpg", type: "image/jpeg", data: "Y2Ft" }],
  ]);
});

it("backing out adds nothing and says nothing", async () => {
  vi.mocked(ImagePicker.launchImageLibraryAsync).mockResolvedValue({
    canceled: true,
    assets: null,
  });
  await attach("library");
  expect(addPicture).not.toHaveBeenCalled();
  expect(onNotice.mock.calls).toEqual([[""]]);
});

it("says what to do about a refused camera, a picture that is too large, and one it cannot read", async () => {
  vi.mocked(ImagePicker.requestCameraPermissionsAsync).mockResolvedValue({
    granted: false,
  } as never);
  await attach("camera");
  expect(ImagePicker.launchCameraAsync).not.toHaveBeenCalled();
  expect(onNotice).toHaveBeenLastCalledWith("Sigo may not use the camera. Allow it in Settings.");

  vi.mocked(ImagePicker.launchImageLibraryAsync).mockResolvedValueOnce(picked);
  saves("a".repeat(12 * 1024 * 1024));
  await attach("library");
  expect(onNotice).toHaveBeenLastCalledWith(
    "Could not upload image. A single image cannot exceed 8 MiB.",
  );

  vi.mocked(ImagePicker.launchImageLibraryAsync).mockRejectedValueOnce(new Error("gone"));
  await attach("library");
  expect(onNotice).toHaveBeenLastCalledWith("Could not open the picture. Please try again.");
  expect(addPicture).not.toHaveBeenCalled();
});
