import { useState } from "react";

import { textsOf, type ReviewedTool, type ToolField } from "./server-tools.ts";

/** What the owner has opened of the tools of a server. */
export interface ToolReading {
  readonly opened: ReadonlySet<string>;
  readonly open: (name: string) => void;
  /** A text is still cut, so nothing can be allowed (rule A8). */
  readonly cut: boolean;
}

export function useToolReading(
  tools: readonly ReviewedTool[],
  /** Whether a card leaves out a part of these texts until they are opened. */
  isCut: (texts: readonly ToolField[]) => boolean,
): ToolReading {
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  return {
    opened,
    open: (name) => setOpened((before) => new Set([...before, name])),
    cut: tools.some((tool) => !opened.has(tool.name) && isCut(textsOf(tool))),
  };
}
