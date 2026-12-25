import { batch, computed, effect, type MouseEvent, signal, Text, View } from "nsh";
import { type DiffLineRange, DiffView, type DiffViewRef } from "nsh/base";

import type { LinePicks } from "./changes-sheet.ts";
import {
  type PatchPiece,
  type PatchSelection,
  patchSelection,
  pickedIn,
  readPatch,
} from "./patch-lines.ts";

export const DIFF_LINE_HEIGHT = 22;
/** Width of a digit of the line numbers, at font size 12. */
const DIGIT_WIDTH = 7.4;

/** How a change looks everywhere (`DiffLines.dc.html`, Decision 0187). */
const LOOK = {
  layout: "unified",
  inline: "word",
  indicators: "classic",
  lineNumbers: true,
  highlighting: true,
  lineHeight: DIFF_LINE_HEIGHT,
  classes: { separator: "bg-transparent", gutter: "bg-transparent" },
} as const;

function Unchanged(props: { readonly lines: number }) {
  return (
    <View class="flex-1 justify-center pl-[82px]">
      <Text class="text-(--text-label) text-fg-subtle select-none">
        {props.lines > 0 ? `${props.lines} unchanged ${props.lines === 1 ? "line" : "lines"}` : ""}
      </Text>
    </View>
  );
}

export interface FileDiffProps {
  readonly testID: string;
  readonly patch: string;
  /** File name, which says the language. */
  readonly name: string;
  readonly onSelect?: ((selection: PatchSelection | null) => void) | undefined;
}

/** What changed in one file, which scrolls on its own. */
export function FileDiff(props: FileDiffProps) {
  const lines = computed(() => readPatch(props.patch));
  return (
    <DiffView
      {...LOOK}
      fontSize={12}
      testID={props.testID}
      patch={props.patch}
      language={props.name}
      renderSeparator={({ gap }) => <Unchanged lines={lines().gaps[gap] ?? 0} />}
      style={{ flex: 1 }}
      onLineSelectionChange={(event) =>
        props.onSelect?.(event.range ? patchSelection(lines(), event.range) : null)
      }
    />
  );
}

export interface DiffPieceProps {
  readonly testID: string;
  readonly file: { readonly path: string; readonly name: string };
  readonly piece: PatchPiece;
  /** Digits of the longest line number of the file, so that its pieces line up. */
  readonly digits: number;
  readonly picks: LinePicks;
}

/** A piece of what changed in one file, as tall as its lines, for a list that holds them all. */
export function DiffPiece(props: DiffPieceProps) {
  const view = signal<DiffViewRef | undefined>(undefined);
  /** The lines the view shows as selected. */
  const shown = signal<DiffLineRange | null>(null);
  effect(() => {
    const pick = props.picks.of(props.file.path);
    const range = pick && pickedIn(props.piece, pick);
    const now = shown();
    // Setting the same lines again would lose the line a drag or a Shift-press started from.
    if (range?.side === now?.side && range?.start === now?.start && range?.end === now?.end) return;
    view()?.setSelectedLines(range);
    shown.set(range);
  });
  /** A piece in the middle of a hunk has a header too, which lies above the edge. */
  const hidden = () => (props.piece.continued ? 1 : 0);
  const rowAt = (event: MouseEvent) => Math.floor(event.position.y / DIFF_LINE_HEIGHT) + hidden();
  // A view makes its own number column as wide as its last number, by this rule.
  const numberWidth = () => Math.ceil(props.digits * DIGIT_WIDTH + 0.5);
  return (
    <View
      class="overflow-hidden"
      style={{ height: (props.piece.rows - hidden()) * DIFF_LINE_HEIGHT }}
      onMouseMove={(event) =>
        props.picks.moved(
          props.file.path,
          props.piece,
          rowAt(event),
          event.pressedButton === "left",
        )
      }
      onMouseUp={(event) =>
        props.picks.released(props.file.path, props.piece, rowAt(event), event.modifiers.shift)
      }
    >
      <DiffView
        {...LOOK}
        fontSize={12}
        ref={(shownView) => view.set(shownView)}
        testID={props.testID}
        patch={props.piece.patch}
        language={props.file.name}
        renderSeparator={({ gap }) => <Unchanged lines={props.piece.gaps[gap] ?? 0} />}
        styles={{
          lineNumber: { width: numberWidth() },
          // Both numbers, the sign and the space around them.
          gutter: { width: numberWidth() * 2 + 42 },
        }}
        style={{
          height: props.piece.rows * DIFF_LINE_HEIGHT,
          marginTop: -hidden() * DIFF_LINE_HEIGHT,
        }}
        onLineSelectionChange={({ range }) => {
          const picked = range && patchSelection(props.piece, range);
          batch(() => {
            shown.set(range);
            if (range && picked) {
              props.picks.pressed(props.file.path, { side: range.side, ...picked.range });
            }
          });
        }}
      />
    </View>
  );
}
