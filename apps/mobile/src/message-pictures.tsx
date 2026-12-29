import * as Clipboard from "expo-clipboard";
import * as ImagePicker from "expo-image-picker";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ActionSheetIOS, Platform } from "react-native";

import {
  ChoiceSheet,
  Sheet,
  useSheet,
  type ChatPicture,
  type ChatPictureDraft,
  type ChoiceOption,
} from "./ui/index.ts";

type Way = "library" | "camera" | "paste";
const WAYS: readonly ChoiceOption<Way>[] = [
  { value: "library", label: "Photo library", icon: "image-outline" },
  { value: "camera", label: "Take a photo", icon: "camera-outline" },
  { value: "paste", label: "Paste picture", icon: "clipboard-outline" },
];

/** A picture that the person picked, as it is uploaded. */
export interface PickedPicture {
  readonly uri: string;
  readonly base64: string;
  readonly mediaType: "image/png" | "image/jpeg";
}

/** What the destination calls the saved picture, for the message that takes it; or why it was not saved. */
export type PictureUploadResult = { readonly savedAs: string } | { readonly problem: string };

/** A limit, and what the person reads when a picture passes it. */
interface PictureLimit {
  readonly max: number;
  readonly problem: string;
}

/** Where the pictures of a message go, and what one message may take there. */
export interface PictureDestination {
  /** The conversation. When it is another object, the uploads to the one before stop. */
  readonly owner: object;
  /** Saves one picture. A failure is a `problem`, not a rejection. */
  readonly upload: (picture: PickedPicture, signal: AbortSignal) => Promise<PictureUploadResult>;
  readonly limits: {
    /** Pictures of one message. */
    readonly count: PictureLimit;
    /** Bytes of one picture. */
    readonly size: PictureLimit;
  };
}

/** The pictures that go with the next message: picked here, and uploaded to the destination right away. */
export function useMessagePictures({
  destination,
  enabled,
  accessSignal,
}: {
  readonly destination: PictureDestination;
  readonly enabled: boolean;
  readonly accessSignal: AbortSignal | undefined;
}): { readonly pictures: ChatPictureDraft | undefined; readonly sheet: ReactNode } {
  const { owner } = destination;
  const { count, size } = destination.limits;
  const [items, set] = useState<readonly ChatPicture[]>([]);
  const [problem, setProblem] = useState("");
  const sheet = useSheet<Way>();
  const lifecycle = useRef<AbortController | undefined>(undefined);
  const uploads = useRef(new Map<string, AbortController>());
  const picking = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    lifecycle.current = controller;
    const running = uploads.current;
    function cancel() {
      controller.abort();
      for (const upload of running.values()) upload.abort();
      running.clear();
    }
    function revoke() {
      cancel();
      set([]);
    }
    if (accessSignal?.aborted) revoke();
    else accessSignal?.addEventListener("abort", revoke, { once: true });
    return () => {
      accessSignal?.removeEventListener("abort", revoke);
      cancel();
    };
  }, [accessSignal, owner]);

  function remove(id: string) {
    uploads.current.get(id)?.abort();
    uploads.current.delete(id);
    setProblem("");
    set((current) => current.filter((picture) => picture.id !== id));
  }

  async function upload(picked: PickedPicture) {
    const id = crypto.randomUUID();
    const controller = new AbortController();
    uploads.current.set(id, controller);
    set((current) => [...current, { id, uri: picked.uri }]);
    const saved = await destination.upload(picked, controller.signal);
    if (controller.signal.aborted) return;
    uploads.current.delete(id);
    const failed = "problem" in saved;
    if (failed) setProblem(saved.problem);
    set((current) =>
      current.map((picture) =>
        picture.id === id
          ? { ...picture, ...(failed ? { failed } : { savedAs: saved.savedAs }) }
          : picture,
      ),
    );
  }

  async function pick(way: Way, signal: AbortSignal) {
    try {
      const sources = await SOURCES[way](count.max - items.length);
      if (signal.aborted || !sources) return;
      if (sources.length === 0) setProblem(NOTHING[way]);
      for (const source of sources.slice(0, count.max - items.length)) {
        if (source.base64.length <= base64Length(size.max)) void upload(source);
        else setProblem(size.problem);
      }
    } catch {
      if (!signal.aborted) setProblem("The picture could not be added. Try again.");
    } finally {
      picking.current = false;
    }
  }

  function add() {
    const signal = lifecycle.current?.signal;
    if (!signal || signal.aborted || picking.current) return;
    if (items.length >= count.max) {
      setProblem(count.problem);
      return;
    }
    picking.current = true;
    setProblem("");
    const choose = (way: Way | undefined) => {
      if (way === undefined || signal.aborted) picking.current = false;
      else void pick(way, signal);
    };
    if (Platform.OS === "ios") {
      ActionSheetIOS.showActionSheetWithOptions(
        { options: [...WAYS.map(({ label }) => label), "Cancel"], cancelButtonIndex: WAYS.length },
        (index) => choose(WAYS[index]?.value),
      );
      return;
    }
    void sheet
      .present()
      .then((outcome) => choose(outcome.status === "confirmed" ? outcome.value : undefined));
  }

  return {
    pictures: enabled ? { items, set, remove, add, problem } : undefined,
    sheet: (
      <Sheet controller={sheet} testID="chat-attach-sheet">
        <ChoiceSheet
          title="Add a picture"
          options={WAYS}
          onSelect={sheet.confirm}
          testID="chat-attach"
        />
      </Sheet>
    ),
  };
}

const base64Length = (bytes: number) => 4 * Math.ceil(bytes / 3);

const NOTHING: Readonly<Record<Way, string>> = {
  library: "The selected pictures could not be opened.",
  camera: "Sigo may not use the camera. You can allow it in the system settings.",
  paste: "There is no picture to paste.",
};

/** The pictures a way brings; undefined when the person went back without one. */
const SOURCES: Readonly<
  Record<Way, (limit: number) => Promise<readonly PickedPicture[] | undefined>>
> = {
  async library(limit) {
    return pickedSources(
      await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ["images"],
        allowsMultipleSelection: true,
        orderedSelection: true,
        selectionLimit: limit,
        quality: 0.9,
        base64: true,
      }),
    );
  },
  async camera() {
    const { granted } = await ImagePicker.requestCameraPermissionsAsync();
    if (!granted) return [];
    return pickedSources(
      await ImagePicker.launchCameraAsync({ mediaTypes: ["images"], quality: 0.9, base64: true }),
    );
  },
  async paste() {
    const pasted = await Clipboard.getImageAsync({ format: "png" });
    if (!pasted) return [];
    const base64 = pasted.data.slice("data:image/png;base64,".length);
    return [{ uri: pasted.data, base64, mediaType: "image/png" }];
  },
};

function pickedSources({
  canceled,
  assets,
}: ImagePicker.ImagePickerResult): readonly PickedPicture[] | undefined {
  if (canceled) return undefined;
  return assets.flatMap(({ uri, base64 }) =>
    base64 ? [{ uri, base64, mediaType: "image/jpeg" }] : [],
  );
}
