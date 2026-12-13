import { MAX_TERMINAL_IMAGE_BYTES, terminalImageTypeSchema } from "@sigo/terminals/contract";
import { requireNativeModule, requireNativeView } from "expo";
import { useEffect, useRef, type Ref } from "react";
import { Platform, type ViewStyle } from "react-native";
import { z } from "zod";

import type { TerminalClipboardOperation } from "./terminal-clipboard-operation.ts";
import { ChatThreadComposerAttach, GlassIconButton } from "./ui/index.ts";

const clipboardContent = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("text"), text: z.string() }),
  z.object({
    kind: z.literal("image"),
    type: terminalImageTypeSchema,
    data: z
      .base64()
      .min(4)
      .max(4 * Math.ceil(MAX_TERMINAL_IMAGE_BYTES / 3)),
  }),
  z.object({ kind: z.enum(["empty", "unsupported", "too-large", "failed"]) }),
]);

const pasteEvent = z.intersection(
  z.object({ id: z.string() }),
  z.union([z.object({ kind: z.literal("start") }), clipboardContent]),
);

export type ClipboardContent = z.infer<typeof clipboardContent>;

interface PasteView {
  cancel(id: string): Promise<void>;
}

interface AndroidClipboard {
  prepare(id: string): void;
  read(id: string): Promise<unknown>;
  cancel(id: string): void;
}

const PasteControl =
  Platform.OS === "ios"
    ? requireNativeView<{
        ref: Ref<PasteView>;
        onPaste(event: { nativeEvent: unknown }): void;
        plain: boolean;
        style: ViewStyle;
      }>("SigoTerminalPaste")
    : undefined;

export function TerminalSystemPaste({
  onStart,
  plain = false,
}: {
  onStart: () => TerminalClipboardOperation | undefined;
  /** A bare glyph for a control inside a surface of its own (the Chat composer); default a filled button. */
  plain?: boolean;
}) {
  const view = useRef<PasteView>(null);
  const pending = useRef<{ id: string; cancel(): void; finish(value: ClipboardContent): void }>(
    undefined,
  );
  useEffect(() => () => pending.current?.cancel(), []);

  function bind(id: string, cancelNative: () => void) {
    pending.current?.cancel();
    const operation = onStart();
    if (!operation || operation.signal.aborted) {
      cancelNative();
      return;
    }
    function release() {
      operation?.signal.removeEventListener("abort", cancel);
      if (pending.current?.id === id) pending.current = undefined;
    }
    function cancel() {
      release();
      cancelNative();
    }
    const reading = {
      id,
      cancel,
      finish(value: ClipboardContent) {
        release();
        void operation.complete(value);
      },
    };
    pending.current = reading;
    operation.signal.addEventListener("abort", cancel, { once: true });
    return reading;
  }

  if (PasteControl)
    return (
      <PasteControl
        ref={view}
        plain={plain}
        style={{ width: 44, height: 44 }}
        onPaste={({ nativeEvent }) => {
          const parsed = pasteEvent.safeParse(nativeEvent);
          if (!parsed.success) return;
          const { id, kind } = parsed.data;
          if (kind === "start") {
            const control = view.current;
            bind(id, () => {
              // The view may already be detached from the native tree; the native view also cancels itself on window detach.
              void control?.cancel(id).catch(() => undefined);
            });
          } else if (pending.current?.id === id) pending.current.finish(parsed.data);
        }}
      />
    );

  async function paste() {
    const native = requireNativeModule<AndroidClipboard>("SigoTerminalPaste");
    const id = crypto.randomUUID();
    const reading = bind(id, () => native.cancel(id));
    if (!reading) return;
    try {
      native.prepare(id);
      const payload = await native.read(id);
      if (pending.current !== reading) return;
      if (payload === null) {
        reading.cancel();
        return;
      }
      const value = clipboardContent.safeParse(payload);
      reading.finish(value.data ?? { kind: "failed" });
    } catch {
      if (pending.current === reading) reading.finish({ kind: "failed" });
    }
  }
  return plain ? (
    <ChatThreadComposerAttach
      testID="terminal-system-paste"
      label="Paste"
      icon="clipboard-outline"
      onPress={() => void paste()}
    />
  ) : (
    <GlassIconButton
      name="clipboard-outline"
      accessibilityLabel="Paste"
      onPress={() => void paste()}
      testID="terminal-system-paste"
    />
  );
}
