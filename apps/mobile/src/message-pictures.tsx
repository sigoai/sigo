import { useStore } from "@sigo/state/react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ActionSheetIOS, Platform } from "react-native";

import {
  pickPictures,
  type PictureForm,
  type PictureTray,
  type PictureWay,
  type TrayPicture,
} from "./picture-sources.ts";
import { ChoiceSheet, Sheet, useSheet, type ChoiceOption } from "./ui/index.ts";

const WAYS: readonly ChoiceOption<PictureWay>[] = [
  { value: "library", label: "Photo library", icon: "image-outline" },
  { value: "camera", label: "Take a photo", icon: "camera-outline" },
  { value: "paste", label: "Paste picture", icon: "clipboard-outline" },
];
/** For a destination that takes any file as it is. */
const FILE: ChoiceOption<PictureWay> = {
  value: "file",
  label: "Choose a file",
  icon: "document-outline",
};
const NOTHING: Readonly<Record<PictureWay, string>> = {
  library: "The selected pictures could not be opened.",
  camera: "Sigo may not use the camera. You can allow it in the system settings.",
  paste: "There is no picture to paste.",
  file: "The selected files could not be opened.",
};

/** A limit, and what the person reads when a picture passes it. */
interface PictureLimit {
  readonly max: number;
  readonly problem: string;
}

/** What one message may take. */
export interface PictureLimits {
  /** Pictures of one message. */
  readonly count: PictureLimit;
  /** Bytes of one picture. A larger one is not added; without `problem` its destination says so beside it. */
  readonly size: { readonly max: number; readonly problem?: string };
}

export interface MessagePictures {
  readonly items: readonly TrayPicture[];
  /** Adds one from there; without a way it asks for one. */
  readonly add: (way?: PictureWay) => void;
  readonly remove: (id: string) => void;
  /** Why the last one is not here. It belongs to no picture in the tray. */
  readonly problem: string;
  readonly clearProblem: () => void;
  readonly sheet: ReactNode;
}

/** The pictures that go with the next message: picked here, and uploaded when their tray has a destination. */
export function useMessagePictures({
  tray,
  form,
  limits: { count, size },
  accessSignal,
}: {
  readonly tray: PictureTray;
  readonly form: PictureForm;
  readonly limits: PictureLimits;
  readonly accessSignal?: AbortSignal | undefined;
}): MessagePictures {
  const items = useStore(tray.items, (all) => all);
  const [problem, setProblem] = useState("");
  const sheet = useSheet<PictureWay>();
  const picking = useRef(false);
  const lifetime = useRef<AbortSignal | undefined>(undefined);
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller.signal;
    return () => controller.abort();
  }, []);
  const files = form === "original";
  const ways = files ? [...WAYS, FILE] : WAYS;

  const room = () => count.max - tray.items.getState().length;

  async function pick(way: PictureWay) {
    const signal = lifetime.current;
    if (signal?.aborted || accessSignal?.aborted) return;
    try {
      const picked = await pickPictures(way, form, { most: room(), maxBytes: size.max });
      if (signal?.aborted || accessSignal?.aborted || !picked) return;
      if (picked.length === 0) setProblem(NOTHING[way]);
      const fits = picked.filter((each) => !size.problem || (each.size ?? 0) <= size.max);
      if (size.problem && fits.length < picked.length) setProblem(size.problem);
      if (fits.length > room()) setProblem(count.problem);
      tray.add(fits.slice(0, room()));
    } catch {
      if (!signal?.aborted && !accessSignal?.aborted)
        setProblem(`The ${way === "file" ? "file" : "picture"} could not be added. Try again.`);
    } finally {
      picking.current = false;
    }
  }

  function add(asked?: PictureWay) {
    if (accessSignal?.aborted || picking.current) return;
    if (room() <= 0) {
      setProblem(count.problem);
      return;
    }
    picking.current = true;
    setProblem("");
    const choose = (way: PictureWay | undefined) => {
      if (way === undefined) picking.current = false;
      else void pick(way);
    };
    if (asked !== undefined) {
      choose(asked);
      return;
    }
    if (Platform.OS === "ios") {
      ActionSheetIOS.showActionSheetWithOptions(
        { options: [...ways.map(({ label }) => label), "Cancel"], cancelButtonIndex: ways.length },
        (index) => choose(ways[index]?.value),
      );
      return;
    }
    void sheet
      .present()
      .then((outcome) => choose(outcome.status === "confirmed" ? outcome.value : undefined));
  }

  return {
    items,
    add,
    remove(id) {
      setProblem("");
      tray.remove(id);
    },
    problem,
    clearProblem: () => setProblem(""),
    sheet: (
      <Sheet controller={sheet} testID="chat-attach-sheet">
        <ChoiceSheet
          title={files ? "Add a picture or file" : "Add a picture"}
          options={ways}
          onSelect={sheet.confirm}
          testID="chat-attach"
        />
      </Sheet>
    ),
  };
}
