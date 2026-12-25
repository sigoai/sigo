import { MAX_TERMINAL_IMAGE_BYTES, terminalImageTypeSchema } from "@sigo/terminals/contract";
import { requireNativeModule, requireNativeView } from "expo";
import { useEffect, useRef, type Ref } from "react";
import { Platform, Pressable, type ViewStyle } from "react-native";
import { z } from "zod";

import { useThemeColors } from "./platform/theme/useThemeColors.ts";
import type { TerminalClipboardOperation } from "./terminal-clipboard-operation.ts";
import { Icon } from "./ui/index.ts";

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
        surfaceColor: string;
        glyphColor: string;
        style: ViewStyle;
      }>("SigoTerminalPaste")
    : undefined;

/** The system's own paste button, drawn as a bare glyph on a `surface-float` card. */
export function TerminalSystemPaste({
  onStart,
}: {
  onStart: () => TerminalClipboardOperation | undefined;
}) {
  const colors = useThemeColors();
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
        surfaceColor={colors.surfaceFloat}
        glyphColor={colors.fgMuted}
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
  return (
    <Pressable
      testID="terminal-system-paste"
      accessibilityRole="button"
      accessibilityLabel="Paste"
      onPress={() => void paste()}
      className="h-11 w-11 items-center justify-center active:opacity-70"
    >
      <Icon name="clipboard-outline" size={20} color={colors.fgMuted} />
    </Pressable>
  );
}
