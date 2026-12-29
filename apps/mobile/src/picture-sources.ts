import { PICTURE_TYPES, type TrayItem, type UploadTray } from "@sigo/bots/client";
import * as Clipboard from "expo-clipboard";
import { getDocumentAsync } from "expo-document-picker";
import { File } from "expo-file-system";
import { ImageManipulator, SaveFormat } from "expo-image-manipulator";
import * as ImagePicker from "expo-image-picker";
import { Platform } from "react-native";
import { toByteArray } from "react-native-quick-base64";

/** A picture, or another file, that the person picked. */
export interface PickedPicture {
  /** For the thumbnail. */
  readonly uri: string;
  readonly name: string;
  /** Of the bytes that `read` gives. */
  readonly mediaType: string;
  /** Of the bytes that `read` gives. Absent when they are made only then. */
  readonly size?: number | undefined;
  readonly read: () => Promise<Uint8Array>;
}
export type PictureTray = UploadTray<PickedPicture>;
export type TrayPicture = TrayItem<PickedPicture>;

/** Where a picture for a message comes from. `file`: any file of the phone. */
export type PictureWay = "library" | "camera" | "paste" | "file";

/** `original`: the file as it is. `jpeg`: made smaller on the way in. Every computer takes both. */
export type PictureForm = "original" | "jpeg";

const QUALITY = 0.9;

/** The pictures a way brings; undefined when the person went back without one. */
export function pickPictures(
  way: PictureWay,
  form: PictureForm,
  { most, maxBytes }: { readonly most: number; readonly maxBytes: number | undefined },
): Promise<readonly PickedPicture[] | undefined> {
  if (way === "library") return fromLibrary(form, most);
  if (way === "file") return fromFiles();
  return way === "camera" ? fromCamera(form) : fromClipboard(maxBytes);
}

async function fromLibrary(form: PictureForm, most: number) {
  const picked = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ["images"],
    allowsMultipleSelection: true,
    orderedSelection: true,
    selectionLimit: most,
    ...(form === "jpeg"
      ? { quality: QUALITY, base64: true }
      : {
          // Only both together hand over the file itself.
          quality: 1,
          preferredAssetRepresentationMode:
            ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Current,
        }),
  });
  return form === "jpeg" ? jpegs(picked) : originals(picked);
}

async function fromCamera(form: PictureForm) {
  const { granted } = await ImagePicker.requestCameraPermissionsAsync();
  if (!granted) return [];
  if (form === "jpeg")
    return jpegs(
      await ImagePicker.launchCameraAsync({
        mediaTypes: ["images"],
        quality: QUALITY,
        base64: true,
      }),
    );
  const taken = await ImagePicker.launchCameraAsync({
    mediaTypes: ["images"],
    // Android has the file of the camera. iOS has a picture that is not a file yet, and this makes it one.
    quality: Platform.OS === "android" ? 1 : QUALITY,
  });
  // The name that the system makes up for it says nothing.
  return originals(taken, () => "");
}

/** Each goes as it is, also a photo in a form that the library would convert: the person chose the file. */
async function fromFiles(): Promise<readonly PickedPicture[] | undefined> {
  // Without a copy, which could be of any size. iOS makes one by itself.
  const picked = await getDocumentAsync({ multiple: true, copyToCacheDirectory: false });
  if (picked.canceled) return undefined;
  return picked.assets.map(({ uri, name, size, mimeType }) => ({
    uri,
    name,
    mediaType: mimeType ?? "application/octet-stream",
    // Not every app that offers files says it, and one of any size would be read whole.
    size: size ?? (new File(uri).size || undefined),
    read: () => new File(uri).bytes(),
  }));
}

/** The system hands over what is drawn, not the file it came from. */
async function fromClipboard(maxBytes = Infinity) {
  const png = await Clipboard.getImageAsync({ format: "png" });
  if (!png) return [];
  const lossless = inline(png.data, "image/png");
  if (lossless.size <= maxBytes) return [lossless];
  // A photo is several times larger as PNG than it ever was.
  const jpeg = await Clipboard.getImageAsync({ format: "jpeg", jpegQuality: QUALITY });
  return [jpeg ? inline(jpeg.data, "image/jpeg") : lossless];
}

function inline(data: string, mediaType: string) {
  // Android breaks it into lines, and those are not base64.
  const uri = data.replace(/\s/g, "");
  return { uri, ...encoded(uri.slice(uri.indexOf(",") + 1), mediaType) };
}

function encoded(base64: string, mediaType: string) {
  const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
  return {
    name: "",
    mediaType,
    size: (base64.length / 4) * 3 - padding,
    read: async () => toByteArray(base64),
  };
}

function jpegs({
  canceled,
  assets,
}: ImagePicker.ImagePickerResult): readonly PickedPicture[] | undefined {
  if (canceled) return undefined;
  return assets.flatMap(({ uri, base64 }) =>
    base64 ? [{ uri, ...encoded(base64, "image/jpeg") }] : [],
  );
}

function originals(
  { canceled, assets }: ImagePicker.ImagePickerResult,
  nameOf = ({ fileName }: ImagePicker.ImagePickerAsset) => fileName ?? "",
): readonly PickedPicture[] | undefined {
  if (canceled) return undefined;
  return assets.map((asset) => {
    const { uri, mimeType, fileSize } = asset;
    const name = nameOf(asset);
    if (mimeType && PICTURE_TYPES.includes(mimeType))
      return {
        uri,
        name,
        mediaType: mimeType,
        size: fileSize ?? undefined,
        read: () => new File(uri).bytes(),
      };
    // Made only when it is uploaded: ten photos would keep the field waiting.
    return {
      uri,
      name: name.replace(/\.[^.]*$/, ".jpg"),
      mediaType: "image/jpeg",
      read: () => asJpeg(uri),
    };
  });
}

/** The same picture in its own size, in a form that a computer takes. */
async function asJpeg(uri: string): Promise<Uint8Array> {
  const drawn = await ImageManipulator.manipulate(uri).renderAsync();
  const made = new File(
    (await drawn.saveAsync({ compress: QUALITY, format: SaveFormat.JPEG })).uri,
  );
  try {
    return await made.bytes();
  } finally {
    made.delete();
  }
}
