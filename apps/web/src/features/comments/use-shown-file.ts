import { isInlineAttachmentType } from "@sigo/collab/schema";
import { use, useEffect, useEffectEvent, useState } from "react";

import { CommentFilesContext } from "./comment-files.ts";

/** Gives the bytes the type they are shown as, or undefined when they are not shown. */
export type ReadShownFile = (blob: Blob) => Blob | undefined;

const readImage: ReadShownFile = (blob) => (isInlineAttachmentType(blob.type) ? blob : undefined);

/**
 * An upload that is shown in the page, once `wanted`. `src` is undefined until it is there, and `failed`
 * when it cannot be shown. A failed one is tried again when the device is online.
 */
export function useShownFile(
  url: string,
  wanted: boolean,
  read: ReadShownFile = readImage,
): { readonly src: string | undefined; readonly failed: boolean; readonly fail: () => void } {
  const files = use(CommentFilesContext);
  const canLoad = files !== null;
  const load = useEffectEvent((signal: AbortSignal) => files?.load(url, signal));
  const readShown = useEffectEvent(read);
  const [file, setFile] = useState<{ readonly url: string; readonly shown: string | null }>();
  const [attempt, setAttempt] = useState(0);
  const current = file?.url === url ? file : undefined;
  const failed = !canLoad || current?.shown === null;

  useEffect(() => {
    if (!canLoad || !wanted) return;
    const controller = new AbortController();
    const { signal } = controller;
    let shown: string | null = null;
    void load(signal)
      ?.then((blob) => {
        if (signal.aborted) return;
        const readable = readShown(blob);
        if (readable) shown = URL.createObjectURL(readable);
        setFile({ url, shown });
      })
      .catch(() => {
        if (!signal.aborted) setFile({ url, shown: null });
      });
    return () => {
      controller.abort();
      if (shown !== null) URL.revokeObjectURL(shown);
    };
  }, [url, canLoad, wanted, attempt]);

  const retry = useEffectEvent(() => {
    setFile(undefined);
    setAttempt((before) => before + 1);
  });
  useEffect(() => {
    if (!failed) return;
    window.addEventListener("online", retry);
    return () => window.removeEventListener("online", retry);
  }, [failed]);

  return {
    src: current?.shown ?? undefined,
    failed,
    // The bytes come from a person or an agent: what does not decode is a file after all.
    fail: () => setFile({ url, shown: null }),
  };
}
