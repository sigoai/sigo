import { MAX_TERMINAL_IMAGE_BYTES } from "@sigo/terminals/contract";
import { ImageManipulator, SaveFormat } from "expo-image-manipulator";
import * as ImagePicker from "expo-image-picker";
import { useRef } from "react";

import { CLIPBOARD_FAILURES } from "./terminal-clipboard-operation.ts";
import type { TerminalPicture } from "./terminal-pictures.ts";
import type { TerminalAttachmentSource } from "./ui/index.ts";

const MAX_BASE64_LENGTH = 4 * Math.ceil(MAX_TERMINAL_IMAGE_BYTES / 3);
/** Keeps a phone screenshot at its own size. A camera original is several times larger and takes most of a minute to upload. */
const MAX_SIDE = 2560;

/** Asks for one picture for the message box; it is sent with the draft. */
export function useAttachPicture({
  addPicture,
  onNotice,
}: {
  readonly addPicture: (picture: Omit<TerminalPicture, "id">) => void;
  readonly onNotice: (message: string) => void;
}) {
  const picking = useRef(false);

  async function pick(source: TerminalAttachmentSource) {
    const options = { mediaTypes: ["images" as const] };
    if (source === "camera") {
      const permission = await ImagePicker.requestCameraPermissionsAsync();
      if (!permission.granted) {
        onNotice("Sigo may not use the camera. Allow it in Settings.");
        return;
      }
    }
    const picked =
      source === "camera"
        ? await ImagePicker.launchCameraAsync(options)
        : await ImagePicker.launchImageLibraryAsync(options);
    const asset = picked.assets?.[0];
    if (picked.canceled || !asset) return;
    const picture = await uploadablePicture(asset.uri);
    if (!picture) onNotice("Could not read the picture. Please try again.");
    else if (picture.data.length > MAX_BASE64_LENGTH) onNotice(CLIPBOARD_FAILURES["too-large"]);
    else addPicture(picture);
  }

  return async (source: TerminalAttachmentSource) => {
    if (picking.current) return;
    picking.current = true;
    onNotice("");
    await pick(source).catch(() => onNotice("Could not open the picture. Please try again."));
    picking.current = false;
  };
}

/** The picture as an upright JPEG no larger than `MAX_SIDE`. */
export async function uploadablePicture(
  uri: string,
): Promise<Omit<TerminalPicture, "id"> | undefined> {
  const image = await ImageManipulator.manipulate(uri, {
    maxWidth: MAX_SIDE,
    maxHeight: MAX_SIDE,
  }).renderAsync();
  const saved = await image.saveAsync({ base64: true, compress: 0.8, format: SaveFormat.JPEG });
  return saved.base64 ? { uri: saved.uri, type: "image/jpeg", data: saved.base64 } : undefined;
}
