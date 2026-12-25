import { cleanup, computed, effect, signal, Text, View } from "nsh";
import { DiffView } from "nsh/base";

import { type PatchSelection, patchSelection, readPatch } from "./patch-lines.ts";

export const DIFF_LINE_HEIGHT = 22;
/** A diff as tall as its lines makes them all, so a long one is made over several frames. */
const ROWS_PER_FRAME = 40;

export interface FileDiffProps {
  readonly testID: string;
  readonly patch: string;
  /** File name, which says the language. */
  readonly name: string;
  readonly onSelect?: ((selection: PatchSelection | null) => void) | undefined;
  /** As tall as its lines, for a view that scrolls several of them. */
  readonly fitContent?: boolean;
}

/** What changed in one file (`DiffLines.dc.html`, Decision 0187). */
export function FileDiff(props: FileDiffProps) {
  const lines = computed(() => readPatch(props.patch));
  const made = signal(ROWS_PER_FRAME);
  effect(() => {
    if (!props.fitContent || made() >= lines().rows) return;
    const frame = requestAnimationFrame(() => made.set(made() + ROWS_PER_FRAME));
    cleanup(() => cancelAnimationFrame(frame));
  });
  const diff = () => (
    <DiffView
      testID={props.testID}
      patch={props.patch}
      language={props.name}
      layout="unified"
      inline="word"
      indicators="classic"
      lineNumbers
      highlighting
      fontSize={12}
      lineHeight={DIFF_LINE_HEIGHT}
      renderSeparator={(separator) => {
        const hidden = () => lines().gaps[separator.gap] ?? 0;
        return (
          <View class="flex-1 justify-center pl-[82px]">
            <Text class="text-(--text-label) text-fg-subtle select-none">
              {hidden() > 0 ? `${hidden()} unchanged ${hidden() === 1 ? "line" : "lines"}` : ""}
            </Text>
          </View>
        );
      }}
      classes={{ separator: "bg-transparent", gutter: "bg-transparent" }}
      style={
        props.fitContent
          ? { height: Math.min(made(), lines().rows) * DIFF_LINE_HEIGHT }
          : { flex: 1 }
      }
      onLineSelectionChange={(event) =>
        props.onSelect?.(event.range ? patchSelection(lines(), event.range) : null)
      }
    />
  );
  if (!props.fitContent) return diff();
  return (
    // A diff that is still growing would take the wheel for itself and scroll inside.
    <View
      class={made() < lines().rows ? "pointer-events-none" : ""}
      style={{ height: lines().rows * DIFF_LINE_HEIGHT }}
    >
      {diff()}
    </View>
  );
}
