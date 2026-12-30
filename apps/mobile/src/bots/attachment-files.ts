import {
  cutAttachmentName,
  type BotAttachmentData,
  type BotAttachment,
  type BotPicture,
} from "@sigo/bots/contract";
import { randomUUID } from "expo-crypto";
import { Directory, File, Paths } from "expo-file-system";
import { Asset, requestPermissionsAsync } from "expo-media-library";
import { shareAsync } from "expo-sharing";
import { Platform } from "react-native";

// The bytes of an Attachment as a file of this app, for as long as the system needs one: to draw an original, to add
// it to the photos, and to hand a file to the share sheet. Sigo itself never opens what is in it.

const ENDINGS: Readonly<Record<string, string>> = {
  "image/gif": "gif",
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

/** File systems take 255 bytes for a name, and one character has up to four. */
const LONGEST_NAME = 60;

/** The name is from outside: it must not lead to another directory or hide the file. */
export function fileName(name: string): string {
  // oxlint-disable-next-line no-control-regex -- control characters are what has to go
  const plain = name.replace(/[/\\:\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, "_");
  return cutAttachmentName(plain.replace(/^[.\s]+/, "").trim(), LONGEST_NAME) || "attachment";
}

const shelf = () => new Directory(Paths.cache, "attachments");

/** One file in a directory of its own, so that it can keep its name. */
export interface TemporaryFile {
  readonly uri: string;
  readonly remove: () => void;
}

function writeFile(name: string, data: Uint8Array): TemporaryFile {
  const directory = new Directory(shelf(), randomUUID());
  directory.create({ intermediates: true });
  const file = new File(directory, name);
  file.writeSync(data);
  return {
    uri: file.uri,
    remove() {
      if (directory.exists) directory.delete();
    },
  };
}

/** The ending comes from the bytes that the Runtime read, not from the name. */
export function writePicture({ id }: BotPicture, { data, mediaType }: BotAttachmentData) {
  return writeFile(`${fileName(id)}.${ENDINGS[mediaType] ?? "png"}`, data);
}

/** What a share left behind. Another app may read its file after the sheet is gone, so it goes with the next visit. */
export function clearAttachmentFiles(): void {
  const directory = shelf();
  if (directory.exists) directory.delete();
}

/** Adds the original to the photos of the phone. `denied`: Sigo may not add to them. */
export async function saveToPhotos(
  picture: BotPicture,
  data: BotAttachmentData,
): Promise<"saved" | "denied"> {
  const { granted } = await requestPermissionsAsync(true);
  if (!granted) return "denied";
  const file = writePicture(picture, data);
  try {
    await Asset.create(file.uri);
    return "saved";
  } finally {
    file.remove();
  }
}

/** The folder of the last file, where the next one starts. */
let lastFolder: string | undefined;

/**
 * Saves a file on the phone. On iOS that is in the sheet of the system. The one of Android offers only other apps, so
 * there the person chooses a folder. True when this knows that the file is saved.
 */
export async function saveFile({ name }: BotAttachment, data: BotAttachmentData): Promise<boolean> {
  if (Platform.OS !== "android") {
    // iOS would add a second ending to a name that does not fit the type.
    await shareAsync(writeFile(fileName(name), data.data).uri, {});
    return false;
  }
  const folder = await Directory.pickDirectoryAsync(lastFolder).catch((error: unknown) => {
    if (error instanceof Error && "code" in error && error.code === "ERR_PICKER_CANCELLED")
      return undefined;
    throw error;
  });
  if (!folder) return false;
  lastFolder = folder.uri;
  // With any other type Android would add an ending of its own. A name that is taken gets a number.
  const file = folder.createFile(fileName(name), "application/octet-stream");
  try {
    file.writeSync(data.data);
  } catch (error) {
    file.delete();
    throw error;
  }
  return true;
}
