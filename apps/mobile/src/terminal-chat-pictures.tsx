import type { ChatTerminal } from "@sigo/conversations/client";
import { terminalImageNotice } from "@sigo/terminals/client";
import { MAX_TERMINAL_IMAGE_BYTES } from "@sigo/terminals/contract";
import * as Clipboard from "expo-clipboard";
import * as ImagePicker from "expo-image-picker";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ActionSheetIOS, Platform } from "react-native";
import { toByteArray } from "react-native-quick-base64";

import {
  ChoiceSheet,
  Sheet,
  useSheet,
  type ChatPicture,
  type ChatPictureDraft,
  type ChoiceOption,
} from "./ui/index.ts";

const MAX_PICTURES = 4;
const MAX_BASE64_LENGTH = 4 * Math.ceil(MAX_TERMINAL_IMAGE_BYTES / 3);

type Way = "library" | "camera" | "paste";
const WAYS: readonly ChoiceOption<Way>[] = [
  { value: "library", label: "Photo library", icon: "image-outline" },
  { value: "camera", label: "Take a photo", icon: "camera-outline" },
  { value: "paste", label: "Paste picture", icon: "clipboard-outline" },
];

export interface PictureSource {
  readonly uri: string;
  readonly base64: string;
  readonly mediaType: "image/png" | "image/jpeg";
}

/** The pictures that go with the next message: picked here, and saved on the computer right away. */
export function useChatPictures({
  chat,
  enabled,
  accessSignal,
}: {
  readonly chat: ChatTerminal;
  readonly enabled: boolean;
  readonly accessSignal: AbortSignal | undefined;
}): { readonly pictures: ChatPictureDraft | undefined; readonly sheet: ReactNode } {
  const [items, set] = useState<readonly ChatPicture[]>([]);
  const [problem, setProblem] = useState("");
  const lifecycle = useRef<AbortController | undefined>(undefined);
  const uploads = useRef(new Map<string, AbortController>());
  const { add, sheet } = usePicturePicker({
    taken: items.length,
    signal: () => lifecycle.current?.signal,
    onPick: (source) => void upload(source),
    onProblem: setProblem,
  });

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
  }, [accessSignal, chat]);

  function remove(id: string) {
    uploads.current.get(id)?.abort();
    uploads.current.delete(id);
    setProblem("");
    set((current) => current.filter((picture) => picture.id !== id));
  }

  async function upload({ uri, base64, mediaType }: PictureSource) {
    const id = crypto.randomUUID();
    const controller = new AbortController();
    uploads.current.set(id, controller);
    set((current) => [...current, { id, uri }]);
    const saved = await chat.putImage(toByteArray(base64), mediaType, controller.signal);
    if (controller.signal.aborted) return;
    uploads.current.delete(id);
    const failed = "refusal" in saved;
    if (failed) setProblem(saved.refusal.text);
    set((current) =>
      current.map((picture) =>
        picture.id === id
          ? { ...picture, ...(failed ? { failed } : { path: saved.path }) }
          : picture,
      ),
    );
  }

  return {
    pictures: enabled ? { items, set, remove, add, problem } : undefined,
    sheet,
  };
}

/** Asks where a picture comes from, and gives what was picked. */
export function usePicturePicker({
  taken,
  signal: current,
  onPick,
  onProblem,
}: {
  /** How many the message has already. */
  readonly taken: number;
  /** Ends what was asked for; undefined while nothing can be added. */
  readonly signal: () => AbortSignal | undefined;
  readonly onPick: (source: PictureSource) => void;
  readonly onProblem: (problem: string) => void;
}): { readonly add: () => void; readonly sheet: ReactNode } {
  const sheet = useSheet<Way>();
  const picking = useRef(false);

  async function pick(way: Way, signal: AbortSignal) {
    try {
      const sources = await SOURCES[way](MAX_PICTURES - taken);
      if (signal.aborted || !sources) return;
      if (sources.length === 0) onProblem(NOTHING[way]);
      for (const source of sources.slice(0, MAX_PICTURES - taken)) {
        if (source.base64.length <= MAX_BASE64_LENGTH) onPick(source);
        else onProblem(terminalImageNotice.tooLarge);
      }
    } catch {
      if (!signal.aborted) onProblem("The picture could not be added. Try again.");
    } finally {
      picking.current = false;
    }
  }

  function add() {
    const signal = current();
    if (!signal || signal.aborted || picking.current) return;
    if (taken >= MAX_PICTURES) {
      onProblem("A message takes up to four pictures.");
      return;
    }
    picking.current = true;
    onProblem("");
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
    add,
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

const NOTHING: Readonly<Record<Way, string>> = {
  library: "The selected pictures could not be opened.",
  camera: "Sigo may not use the camera. You can allow it in the system settings.",
  paste: "There is no picture to paste.",
};

/** The pictures a way brings; undefined when the person went back without one. */
const SOURCES: Readonly<
  Record<Way, (limit: number) => Promise<readonly PictureSource[] | undefined>>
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
}: ImagePicker.ImagePickerResult): readonly PictureSource[] | undefined {
  if (canceled) return undefined;
  return assets.flatMap(({ uri, base64 }) =>
    base64 ? [{ uri, base64, mediaType: "image/jpeg" }] : [],
  );
}
