import { captureAnchor, locateSelectionAnchor } from "@sigo/explainers/client";
import {
  selectionLocationSchema,
  selectionPageSchema,
  selectionRectSchema,
  type SelectionAnchor,
  type SelectionPage,
  type SelectionRect,
} from "@sigo/explainers/contract";
import { useMemo, useRef, useState, type ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { z } from "zod";

import { Button } from "../ui/index.ts";
import { ExplainerCopyButton } from "./explainer-copy-button.tsx";
import { NativeExplainerReader } from "./native-explainer-reader.tsx";

const readerEventSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("explainer-selection-page"), page: selectionPageSchema }),
  z.object({
    kind: z.literal("explainer-selection"),
    rect: selectionRectSchema,
    location: selectionLocationSchema,
  }),
  z.object({ kind: z.literal("explainer-selection-position"), rect: selectionRectSchema }),
  z.object({ kind: z.literal("explainer-selection-clear") }),
]);

interface ReaderContentProps {
  document: string;
  find: string;
  version: number;
  threads: readonly { version: number; anchor: SelectionAnchor }[];
  onUnavailable: () => void;
  onAsk?: ((anchor: SelectionAnchor) => void) | undefined;
  onComment?: ((anchor: SelectionAnchor) => void) | undefined;
  children?: ReactNode;
}

export function MobileExplainerReaderContent({
  document,
  find,
  version,
  threads,
  onUnavailable,
  onAsk,
  onComment,
  children,
}: ReaderContentProps) {
  const model = useRef<SelectionPage>([]);
  const [page, setPage] = useState<SelectionPage>([]);
  const [selection, setSelection] = useState<{ anchor: SelectionAnchor; rect: SelectionRect }>();
  const [height, setHeight] = useState(0);
  const command = useMemo(() => {
    const locations = threads
      .map((thread) => locateSelectionAnchor(thread.anchor, page, thread.version === version))
      .filter((location) => location !== undefined)
      .slice(0, 250);
    return JSON.stringify({ kind: "explainer-marks", locations });
  }, [page, threads, version]);

  function onEvent({ nativeEvent }: { nativeEvent: { data: string } }) {
    if (nativeEvent.data.length > 2 * 1024 * 1024) return;
    let raw: unknown;
    try {
      raw = JSON.parse(nativeEvent.data);
    } catch {
      // An incomplete platform message cannot create a selection.
      return;
    }
    const parsed = readerEventSchema.safeParse(raw);
    if (!parsed.success) return;
    const event = parsed.data;
    switch (event.kind) {
      case "explainer-selection-page":
        model.current = event.page;
        setPage(event.page);
        setSelection(undefined);
        break;
      case "explainer-selection": {
        const anchor = captureAnchor(model.current, event.location);
        setSelection(anchor ? { anchor, rect: event.rect } : undefined);
        break;
      }
      case "explainer-selection-position":
        setSelection((current) => current && { ...current, rect: event.rect });
        break;
      case "explainer-selection-clear":
        setSelection(undefined);
        break;
    }
  }

  const toolbar = selection && selection.rect.bottom > 0 && selection.rect.top < height;
  return (
    <View style={styles.fill} onLayout={(event) => setHeight(event.nativeEvent.layout.height)}>
      <NativeExplainerReader
        style={styles.fill}
        document={document}
        find={find}
        command={command}
        onReaderEvent={onEvent}
        onUnavailable={onUnavailable}
      />
      {toolbar && (onAsk || onComment) ? (
        <View
          accessibilityLabel="Selection"
          className="absolute left-4 right-4 flex-row justify-center"
          style={{ top: Math.max(0, Math.min(height - 54, selection.rect.bottom + 6)) }}
          pointerEvents="box-none"
        >
          <View className="flex-row gap-1 rounded-full border border-line-hair bg-surface-card px-2">
            {onAsk && (
              <Button variant="ghost" onPress={() => onAsk(selection.anchor)}>
                Ask
              </Button>
            )}
            {onComment && (
              <Button variant="ghost" onPress={() => onComment(selection.anchor)}>
                Comment
              </Button>
            )}
            <ExplainerCopyButton value={selection.anchor.quote} copied="Copied">
              Copy
            </ExplainerCopyButton>
          </View>
        </View>
      ) : (
        children
      )}
    </View>
  );
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
