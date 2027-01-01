import { useState } from "react";

/** What a scrolling text shows now, in the units of the device. */
export interface TextViewport {
  readonly height: number;
  readonly contentHeight: number;
  readonly offset: number;
  readonly lineHeight: number;
}

/** How far a text that decides something was read (rule A8). */
export interface TextReading {
  /** Its end was on the screen. It stays so when the person scrolls back. */
  readonly read: boolean;
  /** About how many lines are below what is shown now. */
  readonly linesBelow: number;
  readonly report: (viewport: TextViewport) => void;
}

interface Progress {
  readonly textKey: string;
  readonly read: boolean;
  readonly linesBelow: number;
}

/** Fractions of a pixel are left over at the end of a zoomed page. */
const END_TOLERANCE = 1;

/**
 * Follows the reading of one text. Another `textKey` is another text, which was not read. A view that was not drawn yet
 * has no height and counts as not read.
 */
export function useTextReading(textKey: string): TextReading {
  const [progress, setProgress] = useState<Progress>({ textKey, read: false, linesBelow: 0 });
  const current = progress.textKey === textKey ? progress : { textKey, read: false, linesBelow: 0 };

  function report({ height, contentHeight, offset, lineHeight }: TextViewport) {
    if (height <= 0 || contentHeight <= 0) return;
    const below = contentHeight - height - offset;
    const linesBelow = below <= END_TOLERANCE ? 0 : Math.ceil(below / lineHeight);
    setProgress((last) => {
      const read = linesBelow === 0 || (last.textKey === textKey && last.read);
      return last.textKey === textKey && last.read === read && last.linesBelow === linesBelow
        ? last
        : { textKey, read, linesBelow };
    });
  }

  return { read: current.read, linesBelow: current.linesBelow, report };
}

export function formatLinesBelow(count: number): string {
  return `${count.toLocaleString("en-US")} more ${count === 1 ? "line" : "lines"}`;
}
