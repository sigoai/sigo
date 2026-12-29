import { useStore } from "@sigo/state/react";
import { useRef, useState, type ReactNode } from "react";
import { ActionSheetIOS, Platform } from "react-native";

import { pickPictures, type PictureForm, type PictureWay } from "./picture-sources.ts";
import type { PictureTray, TrayPicture } from "./picture-tray.ts";
import { ChoiceSheet, Sheet, useSheet, type ChoiceOption } from "./ui/index.ts";

const WAYS: readonly ChoiceOption<PictureWay>[] = [
  { value: "library", label: "Photo library", icon: "image-outline" },
  { value: "camera", label: "Take a photo", icon: "camera-outline" },
  { value: "paste", label: "Paste picture", icon: "clipboard-outline" },
];
const NOTHING: Readonly<Record<PictureWay, string>> = {
  library: "The selected pictures could not be opened.",
  camera: "Sigo may not use the camera. You can allow it in the system settings.",
  paste: "There is no picture to paste.",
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
  /** Offers the ways to add one. */
  readonly add: () => void;
  readonly remove: (id: string) => void;
  /** Why the last one is not here. It belongs to no picture in the tray. */
  readonly problem: string;
  readonly clearProblem: () => void;
  readonly sheet: ReactNode;
}

/** The pictures that go with the next message: picked here, and uploaded by their tray right away. */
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
  const items = useStore(tray.pictures, (pictures) => pictures);
  const [problem, setProblem] = useState("");
  const sheet = useSheet<PictureWay>();
  const picking = useRef(false);

  const room = () => count.max - tray.pictures.getState().length;

  async function pick(way: PictureWay) {
    try {
      const picked = await pickPictures(way, form, { most: room(), maxBytes: size.max });
      if (accessSignal?.aborted || !picked) return;
      if (picked.length === 0) setProblem(NOTHING[way]);
      const fits = picked.filter((each) => !size.problem || (each.size ?? 0) <= size.max);
      if (size.problem && fits.length < picked.length) setProblem(size.problem);
      if (fits.length > room()) setProblem(count.problem);
      tray.add(fits.slice(0, room()));
    } catch {
      if (!accessSignal?.aborted) setProblem("The picture could not be added. Try again.");
    } finally {
      picking.current = false;
    }
  }

  function add() {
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
          title="Add a picture"
          options={WAYS}
          onSelect={sheet.confirm}
          testID="chat-attach"
        />
      </Sheet>
    ),
  };
}
