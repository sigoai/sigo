import {
  type LayoutShellConnectionSnapshot,
  type ShellConnectionSnapshot,
  SigoFiles,
  SigoLayout,
  SigoWebSurface,
} from "sigo-native";

import { toast } from "../ui/index.ts";

/** Shown in place of a terminal name when a file has no terminal to go to. */
export const NO_TERMINAL_REASON = "No terminal on this computer";

/** A computer as Files names it: a Remote machine shares its Environment and differs by its core. */
export interface FileComputer {
  readonly environmentId: string;
  readonly coreId: string;
}

/**
 * Name of the terminal that `Insert path` and `Send` go to: the focused pane, when it is a terminal
 * on the computer that has the file. `null` when there is none. Native code checks again.
 */
export function insertTargetName(
  file: FileComputer,
  shell: ShellConnectionSnapshot,
  layout: LayoutShellConnectionSnapshot | undefined,
): string | null {
  if (!layout || layout.coreId !== file.coreId || shell.environmentId !== file.environmentId) {
    return null;
  }
  const pane = focusedTerminal(layout);
  return pane ? pane.title || "terminal" : null;
}

function focusedTerminal(layout: LayoutShellConnectionSnapshot) {
  const pane = layout.panes.find((entry) => entry.paneId === layout.focusedPaneId);
  return pane && pane.terminalId.length > 0 ? pane : undefined;
}

/** Gives the keyboard to the focused pane when it is a terminal. Any other pane takes no keys. */
export function focusTerminal(layout: LayoutShellConnectionSnapshot | undefined): void {
  const pane = layout && focusedTerminal(layout);
  if (!pane) return;
  void SigoWebSurface.focusPane(pane.paneId).catch(() => {
    // Non-fatal in standalone fixtures.
  });
}

/** Copy for each code of `TerminalInsertError` in `sigo-native/src/files/terminal_insert.rs`. */
const INSERT_FAILURE_COPY = {
  no_terminal: {
    title: `Nothing was inserted: ${NO_TERMINAL_REASON.toLowerCase()}`,
    description: "Select a terminal on the computer that has the file, then try again.",
  },
  invalid_path: {
    title: "Nothing was inserted: this path can't be used",
    description: "Rename the file without special characters, then try again.",
  },
  not_ready: {
    title: "Nothing was inserted: the terminal isn't ready",
    description: "Wait until it is connected, then try again.",
  },
} as const satisfies Readonly<
  Record<string, { readonly title: string; readonly description: string }>
>;

type InsertFailure = keyof typeof INSERT_FAILURE_COPY;

function isInsertFailure(code: string): code is InsertFailure {
  return Object.hasOwn(INSERT_FAILURE_COPY, code);
}

/** Whether the text is in the terminal; a notice says why it is not. */
function reportInsert(insert: () => string | null): boolean {
  let code: string | null;
  try {
    code = insert();
  } catch {
    // The native side did not start, so there is no terminal either.
    code = "no_terminal";
  }
  if (code === null) return true;
  toast({
    ...INSERT_FAILURE_COPY[isInsertFailure(code) ? code : "not_ready"],
    tone: "danger",
  });
  return false;
}

/** Puts the shell-escaped absolute `path` into the focused terminal, without Enter. */
export function insertPath({ environmentId, coreId }: FileComputer, path: string): boolean {
  return reportInsert(() => SigoFiles.insertPathIntoFocusedTerminal(environmentId, coreId, path));
}

/** Puts a reference such as `src/app.ts:2-4` into the focused terminal, without Enter. */
export function insertReference({ environmentId, coreId }: FileComputer, reference: string): void {
  reportInsert(() => SigoFiles.insertIntoFocusedTerminal(environmentId, coreId, reference));
}

/** Opens a file beside the focused pane. Resolves to whether the pane is there. */
export async function openAsPane(
  { environmentId, coreId }: FileComputer,
  path: string,
): Promise<boolean> {
  try {
    await SigoLayout.dispatch({
      type: "openFilePane",
      environmentId,
      coreId,
      path,
      direction: "right",
    });
    return true;
  } catch {
    const name = path.split("/").findLast((part) => part.length > 0) ?? "the file";
    toast({
      title: `Couldn't open ${name} as a pane`,
      description: "Select an open pane on the computer that has the file, then try again.",
      tone: "danger",
    });
    return false;
  }
}
