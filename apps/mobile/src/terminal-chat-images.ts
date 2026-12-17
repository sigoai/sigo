import type { ConversationsClient } from "@sigo/conversations/client";
import { CHAT_IMAGE_FAILURE_COPY } from "@sigo/conversations/headless";
import { MAX_TERMINAL_IMAGE_BYTES, type TerminalReference } from "@sigo/terminals/contract";
import * as Clipboard from "expo-clipboard";
import * as ImagePicker from "expo-image-picker";
import { useEffect, useRef, useState } from "react";
import { ActionSheetIOS } from "react-native";
import { toByteArray } from "react-native-quick-base64";

const MAX_IMAGES = 4;
const MAX_BASE64_LENGTH = 4 * Math.ceil(MAX_TERMINAL_IMAGE_BYTES / 3);

interface DraftImage {
  readonly id: string;
  readonly uri: string;
  readonly status: "uploading" | "ready" | "failed";
  readonly reference?: string;
}

interface ImageSource {
  readonly uri: string;
  readonly base64: string;
  readonly type: "image/png" | "image/jpeg";
}

export function useTerminalChatImages({
  client,
  reference,
  enabled,
  conversationId,
  accessSignal,
  onNotice,
}: {
  readonly client: ConversationsClient | undefined;
  readonly reference: TerminalReference;
  readonly enabled: boolean;
  readonly conversationId: string | undefined;
  readonly accessSignal: AbortSignal | undefined;
  readonly onNotice: (text: string) => void;
}) {
  const [images, setImages] = useState<readonly DraftImage[]>([]);
  const lifecycle = useRef<AbortController | undefined>(undefined);
  const uploads = useRef(new Map<string, AbortController>());
  const picking = useRef(false);
  const previews = useRef(new Map<string, string>());
  const { environmentId, coreId, terminalId: address } = reference;

  useEffect(() => {
    const controller = new AbortController();
    lifecycle.current = controller;
    const activeUploads = uploads.current;
    const recentPreviews = previews.current;
    function cancel() {
      controller.abort();
      for (const upload of activeUploads.values()) upload.abort();
      activeUploads.clear();
      recentPreviews.clear();
    }
    function revoke() {
      cancel();
      setImages([]);
    }
    if (accessSignal?.aborted) revoke();
    else accessSignal?.addEventListener("abort", revoke, { once: true });
    return () => {
      accessSignal?.removeEventListener("abort", revoke);
      cancel();
    };
  }, [accessSignal, environmentId, coreId, address]);

  function remove(ids: readonly string[]) {
    for (const id of ids) {
      uploads.current.get(id)?.abort();
      uploads.current.delete(id);
    }
    setImages((current) => current.filter((image) => !ids.includes(image.id)));
  }

  function addImage(source: ImageSource) {
    if (!client) return;
    const id = crypto.randomUUID();
    const controller = new AbortController();
    uploads.current.set(id, controller);
    setImages((current) => [...current, { id, uri: source.uri, status: "uploading" }]);
    function settle(path?: string) {
      if (controller.signal.aborted) return;
      uploads.current.delete(id);
      setImages((current) =>
        current.map((image) =>
          image.id !== id
            ? image
            : path
              ? { ...image, status: "ready", reference: path }
              : { ...image, status: "failed" },
        ),
      );
    }
    const bytes = toByteArray(source.base64);
    if (bytes.length > MAX_TERMINAL_IMAGE_BYTES) {
      onNotice(CHAT_IMAGE_FAILURE_COPY.invalid);
      settle();
      return;
    }
    void client.uploadImage(reference, { type: source.type, bytes }, controller.signal).then(
      (outcome) => {
        if (controller.signal.aborted) return;
        if (typeof outcome !== "string") {
          if (conversationId && outcome.path.startsWith("[Image ")) {
            const recent = previews.current;
            recent.set(JSON.stringify([conversationId, outcome.path]), source.uri);
            if (recent.size > MAX_IMAGES) {
              const oldest = recent.keys().next().value;
              if (oldest !== undefined) recent.delete(oldest);
            }
          }
          settle(outcome.path);
        } else {
          onNotice(CHAT_IMAGE_FAILURE_COPY[outcome]);
          settle();
        }
      },
      () => {
        if (controller.signal.aborted) return;
        onNotice("Couldn't attach the image. Remove it and try again.");
        settle();
      },
    );
  }

  async function importImages(choice: number, signal: AbortSignal) {
    try {
      let sources: readonly ImageSource[];
      if (choice === 0) {
        const picked = await ImagePicker.launchImageLibraryAsync({
          mediaTypes: ["images"],
          allowsMultipleSelection: true,
          orderedSelection: true,
          selectionLimit: MAX_IMAGES - images.length,
          quality: 0.9,
          base64: true,
        });
        if (picked.canceled) return;
        sources = picked.assets
          .filter((asset) => asset.base64)
          .map(({ uri, base64 }) => ({ uri, base64: base64 ?? "", type: "image/jpeg" }));
      } else {
        const pasted = await Clipboard.getImageAsync({ format: "png" });
        sources = pasted
          ? [
              {
                uri: pasted.data,
                base64: pasted.data.slice("data:image/png;base64,".length),
                type: "image/png",
              },
            ]
          : [];
      }
      if (signal.aborted) return;
      if (sources.length === 0) {
        onNotice(choice === 0 ? "Couldn't open the selected images." : "No image to paste.");
        return;
      }
      if (sources.some(({ base64 }) => base64.length > MAX_BASE64_LENGTH))
        onNotice(CHAT_IMAGE_FAILURE_COPY.invalid);
      for (const source of sources.slice(0, MAX_IMAGES - images.length)) {
        if (source.base64.length <= MAX_BASE64_LENGTH) addImage(source);
      }
    } catch {
      if (!signal.aborted) onNotice("Couldn't attach the image. Try again.");
    } finally {
      picking.current = false;
    }
  }

  function open() {
    const signal = lifecycle.current?.signal;
    if (!enabled || !signal || signal.aborted || picking.current) return;
    if (images.length >= MAX_IMAGES) {
      onNotice("You can attach up to four images.");
      return;
    }
    picking.current = true;
    onNotice("");
    ActionSheetIOS.showActionSheetWithOptions(
      { options: ["Photo Library", "Paste Image", "Cancel"], cancelButtonIndex: 2 },
      (choice) => {
        if (choice === 2 || signal.aborted) picking.current = false;
        else void importImages(choice, signal);
      },
    );
  }

  return {
    images,
    open,
    remove,
    preview: (name: string) => previews.current.get(JSON.stringify([conversationId, name])) ?? null,
    pending: images.some((image) => image.status === "uploading"),
    failed: images.some((image) => image.status === "failed"),
  };
}
