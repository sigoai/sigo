import { type Accessor, cleanup, computed, signal, untracked } from "nsh";
import { Editor, type EditorDecoration, type EditorRef, type EditorSelection } from "nsh/base";
import type { FileLineRangeVm, FilePeekSliceVm } from "sigo-native";

import { AGENT_WRITING_LINE_CLASS } from "../ui/index.ts";
import type { LineRange } from "./FileSelectionToolbar.tsx";

const MARKED_LINE_CLASS = "bg-fill-selected";
const SELECTED_LINE_CLASS = "bg-accent-dim";

const EDITOR_CLASSES = {
  gutter: "pl-3 pr-3.5",
  lineNumber: "text-fg-muted",
  content: "py-2",
  // Nothing can be typed here.
  caret: "opacity-0",
} as const;

/** What the keyboard is on in the text: nothing, its caret, or selected text. */
export type TextKeyboard = "none" | "caret" | "selection";

export interface FileCodeProps {
  readonly testID: string;
  readonly file: Accessor<FilePeekSliceVm>;
  /** Without it the text can be copied, but no lines are picked for a terminal. */
  readonly selection?: {
    readonly range: Accessor<LineRange | null>;
    readonly onSelect: (range: LineRange | null) => void;
  };
  readonly onKeyboardChange?: (keyboard: TextKeyboard) => void;
}

function lineDecoration({ start, end }: FileLineRangeVm, lineClass: string): EditorDecoration {
  return {
    // The start of the next line: a range that ends at the start of a line leaves it out.
    range: { start: { line: start - 1, column: 0 }, end: { line: end, column: 0 } },
    lineClass,
  };
}

/** The lines that hold selected text, `null` for a caret. */
function selectedLines({ anchor, head }: EditorSelection): LineRange | null {
  const forward =
    anchor.line < head.line || (anchor.line === head.line && anchor.column <= head.column);
  const [from, to] = forward ? [anchor, head] : [head, anchor];
  if (from.line === to.line && from.column === to.column) return null;
  // A selection that ends before the first character of a line does not hold that line.
  const last = to.column === 0 ? to.line - 1 : to.line;
  return { start: from.line + 1, end: last + 1 };
}

/** The lines picked after a press on the number of `line`: it alone, up to it, or none again. */
function pressedLines(current: LineRange | null, line: number): LineRange | null {
  if (current?.start === line && current.end === line) return null;
  return { start: current && line > current.start ? current.start : line, end: line };
}

/** The text of a file with its line numbers. Only the lines in view exist as views. */
export function FileCode(props: FileCodeProps) {
  const editor = signal<EditorRef | undefined>(undefined);
  const focused = signal(false);
  /** Text is selected, so the picked lines are its lines and not those of pressed numbers. */
  const textSelected = signal(false);
  const reportKeyboard = () =>
    props.onKeyboardChange?.(!focused() ? "none" : textSelected() ? "selection" : "caret");
  const changeFocus = (next: boolean) => {
    focused.set(next);
    reportKeyboard();
  };
  cleanup(() => {
    if (untracked(focused)) changeFocus(false);
  });
  const deleted = computed(() => props.file().freshness === "deleted");
  const highlightLine = computed(() => props.file().highlightLine ?? null);
  const decorations = computed(() => {
    const { writtenLines } = props.file();
    const line = highlightLine();
    const range = props.selection?.range();
    return [
      ...writtenLines.map((lines) => lineDecoration(lines, AGENT_WRITING_LINE_CLASS)),
      ...(line === null ? [] : [lineDecoration({ start: line, end: line }, MARKED_LINE_CLASS)]),
      ...(range ? [lineDecoration(range, SELECTED_LINE_CLASS)] : []),
    ];
  });

  const mount = (ref: EditorRef) => {
    editor.set(ref);
    const line = untracked(highlightLine);
    if (line !== null) ref.revealPosition({ line: line - 1, column: 0 }, true);
  };

  const pressLine = (line: number) => {
    const { selection } = props;
    if (!selection) return;
    const range = pressedLines(selection.range(), line);
    // Text that was selected before gives way to the picked lines.
    textSelected.set(false);
    const start = { line: line - 1, column: 0 };
    editor()?.setSelections([{ anchor: start, head: start }]);
    selection.onSelect(range);
  };

  return (
    <Editor
      ref={mount}
      testID={props.testID}
      value={props.file().content}
      language={props.file().name}
      highlighting={!deleted()}
      readOnly
      folding={false}
      activeLine={false}
      indentGuides={false}
      scrollBeyondLastLine={false}
      fontSize={12}
      lineHeight={20}
      decorations={decorations()}
      classes={EDITOR_CLASSES}
      accessibilityLabel={`Content of ${props.file().name}`}
      class={deleted() ? "flex-1 text-fg-subtle" : "flex-1 text-fg"}
      onFocus={() => changeFocus(true)}
      onBlur={() => changeFocus(false)}
      onLineNumberPress={({ line }) => pressLine(line + 1)}
      onSelectionChange={({ selections }) => {
        const primary = selections.at(-1);
        const lines = primary ? selectedLines(primary) : null;
        if (lines || textSelected()) props.selection?.onSelect(lines);
        textSelected.set(lines !== null);
        reportKeyboard();
      }}
      onTextPress={() => {
        if (!textSelected()) props.selection?.onSelect(null);
      }}
    />
  );
}
