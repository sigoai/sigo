interface PastedSubTask {
  readonly title: string;
  readonly parentIndex: number | null;
  readonly depth: number;
  readonly checkedOff: boolean;
}

export interface SelectedPastedSubTask {
  readonly index: number;
  readonly title: string;
  readonly parentIndex: number | null;
}

const indentPattern = /^[ \t]*/u;
const listMarkerPattern = /^(?:[-*+\u2022\u25e6\u2013\u2014]|\d+[.)])(?:\s+|$)/u;
const checkboxPattern = /^(?:\[([xX ])\]|([\u2610\u2611\u2612]))(?:\s+|$)/u;

export function parseSubTaskPaste(text: string): readonly PastedSubTask[] {
  return parseSubTaskLines(text.split(/\r\n?|\n/u)).map(({ lineIndex: _lineIndex, ...row }) => row);
}

export function parseSubTaskLines(
  lines: readonly string[],
): readonly (PastedSubTask & { readonly lineIndex: number })[] {
  const rows: (PastedSubTask & { readonly lineIndex: number })[] = [];
  const ancestors: { index: number; indent: number }[] = [];
  for (const [lineIndex, line] of lines.entries()) {
    const whitespace = indentPattern.exec(line)?.[0] ?? "";
    const withoutMarker = line.slice(whitespace.length).replace(listMarkerPattern, "");
    const checkbox = checkboxPattern.exec(withoutMarker);
    const title = withoutMarker.slice(checkbox?.[0].length ?? 0).trim();
    if (!title) continue;

    let indent = 0;
    for (const character of whitespace) {
      indent += character === "\t" ? 4 - (indent % 4) : 1;
    }
    while ((ancestors.at(-1)?.indent ?? -1) >= indent) ancestors.pop();
    const checkedOff = Boolean(
      checkbox && (checkbox[1] ? checkbox[1] !== " " : checkbox[2] !== "\u2610"),
    );
    rows.push({
      lineIndex,
      title,
      parentIndex: ancestors.at(-1)?.index ?? null,
      depth: ancestors.length,
      checkedOff,
    });
    ancestors.push({ index: rows.length - 1, indent });
  }
  return rows;
}

export function selectPastedSubTasks(
  rows: readonly PastedSubTask[],
  selected: ReadonlySet<number>,
): readonly SelectedPastedSubTask[] {
  const selectedParents = new Map<number, number | null>();
  return rows.flatMap(({ title, parentIndex }, index) => {
    const selectedParent = parentIndex === null ? null : (selectedParents.get(parentIndex) ?? null);
    const included = selected.has(index);
    selectedParents.set(index, included ? index : selectedParent);
    return included ? [{ index, title, parentIndex: selectedParent }] : [];
  });
}
