import {
  type Accessor,
  cleanup,
  computed,
  effect,
  type KeyEvent,
  keymap,
  type Point,
  signal,
  View,
  type ViewRef,
} from "nsh";
import { type FilePeekSliceVm, type FilesRailSliceVm, SigoFiles } from "sigo-native";

import { copyText, type DesktopMenuEntry, popupMenu } from "../ui/index.ts";
import { ChangesClean, ChangesOffline } from "./ChangesNotes.tsx";
import { ChangesBody, ChangesList } from "./ChangesSheet.tsx";
import { FileBody, type FileViewMode } from "./FileBody.tsx";
import type { TextKeyboard } from "./FileCode.tsx";
import { FilePeekHeader } from "./FilePeekHeader.tsx";
import { FILE_PEEK_KEYS, readFileKey } from "./files-keyboard.ts";
import { type FilesNavigation, moveSelection, nativeFilesNavigation } from "./files-navigation.ts";
import { FileSelectionToolbar, type LineRange } from "./FileSelectionToolbar.tsx";
import { FileStatusStrip } from "./FileStatusStrip.tsx";
import { type ListKeyboard, listKeyboard } from "./list-keyboard.ts";
import { openInEditor, revealInFinder } from "./local-file-actions.ts";
import type { PatchSelection } from "./patch-lines.ts";
import { insertReference, openAsPane } from "./terminal-actions.ts";

interface StageBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

const EDGES = { top: 0, right: 0, bottom: 0, left: 0 } as const;

/** A narrower window has no room for the list of files beside the changes. */
const CHANGES_LIST_BREAKPOINT = 1080;

export interface FilePeekOverlayProps {
  readonly peek: Accessor<FilePeekSliceVm>;
  /** The Files rail, whose list the arrow keys move through. */
  readonly rail?: Accessor<FilesRailSliceVm> | undefined;
  readonly navigation?: FilesNavigation;
  /** Gives the keyboard to the focused terminal when the peek closes. */
  readonly onFocusTerminal?: () => void;
  readonly windowWidth?: Accessor<number>;
  /** The panes, which the peek lies in the middle of. Without it that is the whole window. */
  readonly stage?: Accessor<StageBounds | undefined> | undefined;
  /** Shows every changed file, one under the other, in place of one file. */
  readonly changesSheet?: Accessor<boolean> | undefined;
  /** Terminal that the selected lines go to, `null` when there is none. */
  readonly insertTarget: Accessor<string | null>;
  readonly initialSelectedRange?: LineRange | null;
  readonly onClose?: () => void;
  readonly onRetry?: () => void;
  readonly onSetViewMode?: (mode: "file" | "diff" | "preview") => void;
  readonly skipNativeMenuPopup?: boolean;
}

/**
 * Floating `FilePeek` viewer (`FilePeek.dc.html`, `FilePeekWide.dc.html`, Decisions 0081 and
 * 0187, `DP-083`, `DP-084`, `DU-013`, `SIGO-1112`), and the Changes sheet (`DeskChanges.dc.html`):
 * the same file, header and keys, with all changed files around it.
 */
export function FilePeekOverlay(props: FilePeekOverlayProps) {
  const selectedRange = signal<LineRange | null>(props.initialSelectedRange ?? null);

  const isOpen = computed(() => props.peek().open);
  const navigation = props.navigation ?? nativeFilesNavigation;
  const sheetRail = computed(() => (props.changesSheet?.() === true ? props.rail : undefined));
  const narrow = computed(() => (props.windowWidth?.() ?? 1440) < CHANGES_LIST_BREAKPOINT);
  const nothingChanged = computed(() => {
    const rail = sheetRail()?.();
    return rail !== undefined && rail.changesState === "ready" && rail.changes.length === 0;
  });
  /** The sheet shows the whole current file in place of the changes. */
  const wholeFile = signal(false);
  /** Lines picked in the changes, which can be of any file in view. */
  const picked = signal<(PatchSelection & { readonly path: string }) | null>(null);
  const canPin = computed(() => props.peek().actions.canPinAsPane);
  /** Another file starts at its top; a new version of the same file keeps its place. */
  const fileKey = computed(() => `${props.peek().environmentId}:${props.peek().resolvedPath}`);
  // Lines selected in one file say nothing about the next one.
  let selectedIn = fileKey();
  effect(() => {
    const key = fileKey();
    if (key === selectedIn) return;
    selectedIn = key;
    selectedRange.set(null);
    wholeFile.set(false);
  });
  const activeMode = computed<FileViewMode>(() => {
    if (sheetRail()) return wholeFile() ? "file" : "diff";
    const raw = props.peek().viewMode;
    if (raw === "diff") return "diff";
    if (raw === "preview") return "preview";
    return "file";
  });

  const handleClose = () => {
    selectedRange.set(null);
    picked.set(null);
    if (props.onClose) {
      props.onClose();
      return;
    }
    try {
      SigoFiles.closeFilePeek();
    } catch {
      // Non-fatal in standalone fixtures.
    }
  };

  const handleRetry = () => {
    if (props.onRetry) {
      props.onRetry();
      return;
    }
    try {
      SigoFiles.retryFilePeek();
    } catch {
      // Non-fatal in standalone fixtures.
    }
  };

  const setViewMode = (mode: "file" | "diff" | "preview") => {
    wholeFile.set(mode === "file");
    picked.set(null);
    if (props.onSetViewMode) {
      props.onSetViewMode(mode);
      return;
    }
    try {
      SigoFiles.setPeekViewMode(mode);
    } catch {
      // Non-fatal in standalone fixtures.
    }
  };

  const handleRevealInFinder = () => {
    revealInFinder(props.peek().resolvedPath || props.peek().path);
  };

  const handleCopyPath = () => {
    void copyText(props.peek().resolvedPath || props.peek().path, "the path");
  };

  const openMoreMenu = (at?: Point) => {
    const current = props.peek();
    const canOpenAsPane = sheetRail() && narrow() && canPin();
    const items: DesktopMenuEntry[] = [
      canOpenAsPane && {
        id: "peek-open-as-pane",
        label: "Open as pane",
        icon: "columns-2",
        onSelect: handleOpenAsPane,
      },
      current.actions.canOpenExternally && {
        id: "peek-open-externally",
        label: "Open in default app",
        icon: "external-link",
        onSelect: () => openInEditor(current.resolvedPath || current.path),
      },
      current.actions.canOpenExternally && {
        id: "peek-reveal-finder",
        label: "Reveal in Finder",
        icon: "folder-open",
        onSelect: handleRevealInFinder,
      },
      (canOpenAsPane || current.actions.canOpenExternally) && { type: "separator" },
      {
        id: "peek-copy-path",
        label: "Copy path",
        icon: "copy",
        shortcut: "Alt+Cmd+C",
        onSelect: handleCopyPath,
      },
      {
        id: "peek-copy-relative",
        label: "Copy relative path",
        icon: "copy",
        onSelect: () => void copyText(current.path, "the path"),
      },
    ];
    void popupMenu(items, {
      menuId: "file-peek-more-menu",
      ...(at !== undefined && { at }),
      ...(props.skipNativeMenuPopup === true && { skipNativePopup: true }),
    });
  };

  const handleSendSelection = () => {
    const range = picked()?.range ?? selectedRange();
    if (!range) return;
    const current = props.peek();
    const path = picked()?.path ?? current.path;
    const ref =
      range.start === range.end ? `${path}:${range.start}` : `${path}:${range.start}-${range.end}`;
    insertReference(current, ref);
  };

  // A click on a terminal takes the keyboard there, and the chord still belongs to the selection.
  const canSend = computed(
    () =>
      isOpen() && (selectedRange() !== null || picked() !== null) && props.insertTarget() !== null,
  );
  effect(() => {
    if (!canSend()) return;
    cleanup(
      keymap.bind("cmd+enter", handleSendSelection, {
        when: "always",
        repeat: false,
        overFocused: true,
      }),
    );
  });

  const handleOpenAsPane = () => {
    const current = props.peek();
    void openAsPane(current, current.resolvedPath || current.path).then((opened) => {
      // Another file can be in the peek by now.
      if (opened && props.peek().resolvedPath === current.resolvedPath) handleClose();
    });
  };

  // The peek holds the keyboard while it is open (decision 0081): the list it came from gets it
  // back, else the terminal.
  const dialog = signal<ViewRef | undefined>(undefined);
  let lender: ListKeyboard | null = null;
  /** The peek or a button in it has the keyboard. */
  const hasKeyboard = signal(false);
  /** The peek itself has the keyboard, not a button in it. */
  const focused = signal(false);
  const textKeyboard = signal<TextKeyboard>("none");

  // A text keeps every key it could edit with, although nothing can be typed in this one.
  effect(() => {
    if (!isOpen() || textKeyboard() === "none") return;
    const keys: [string, () => void][] = [
      ["space", handleClose],
      ["mod+alt+c", handleCopyPath],
    ];
    // Escape ends a selection before it closes the peek.
    if (textKeyboard() === "caret") keys.push(["escape", handleClose]);
    if (canPin()) keys.push(["enter", handleOpenAsPane]);
    for (const [key, run] of keys) {
      cleanup(keymap.bind(key, run, { when: "always", repeat: false, overFocused: true }));
    }
  });

  const takeKeyboard = (view: ViewRef) => {
    dialog.set(view);
    // The view can take the keyboard once it is in the window.
    queueMicrotask(() => {
      if (dialog() !== view || !isOpen()) return;
      lender = listKeyboard();
      view.focus();
    });
  };
  const returnKeyboard = () => {
    if (isOpen()) return;
    dialog.set(undefined);
    focused.set(false);
    textKeyboard.set("none");
    if (!hasKeyboard()) return;
    hasKeyboard.set(false);
    if (!lender?.()) props.onFocusTerminal?.();
    lender = null;
  };
  effect(() => {
    if (!isOpen()) queueMicrotask(returnKeyboard);
  });

  const handleKeyDown = (event: KeyEvent) => {
    const key = readFileKey(event);
    if (key?.kind === "escape") {
      handleClose();
      return;
    }
    // A button in the peek keeps its own keys.
    if (!key || !focused()) return;
    if (key.kind === "togglePeek") handleClose();
    else if (key.kind === "copyPath") handleCopyPath();
    else if (key.kind === "openAsPane" && canPin()) handleOpenAsPane();
    else if (key.kind === "move") {
      const rail = props.rail?.();
      if (rail?.open) {
        moveSelection(rail, key.to, true, navigation);
      }
    }
  };

  /** The sheet lies over the window, a peek in the middle of the panes. */
  const frame = () => {
    if (sheetRail()) {
      const side = narrow() ? 16 : 100;
      return { ...EDGES, paddingTop: 56, paddingBottom: 44, paddingHorizontal: side };
    }
    const stage = props.stage?.();
    return stage
      ? { left: stage.x, top: stage.y, width: stage.width, height: stage.height, padding: 32 }
      : { ...EDGES, padding: 32 };
  };

  return (
    <>
      <If when={isOpen()}>
        <View
          testID="file-peek-overlay-container"
          class="absolute z-30 flex-row justify-center"
          style={frame()}
        >
          <View
            testID="file-peek-scrim"
            focusable={false}
            class={`absolute inset-0 bg-fill-scrim opacity-40 ${sheetRail() ? "" : "rounded-(--radius-card)"}`}
            onPress={handleClose}
          />
          <View
            ref={takeKeyboard}
            testID="file-peek-dialog"
            role="dialog"
            focusable
            captureKeys={focused() ? FILE_PEEK_KEYS : "none"}
            onFocus={() => focused.set(true)}
            onBlur={() => focused.set(false)}
            onFocusIn={() => hasKeyboard.set(true)}
            onFocusOut={() => hasKeyboard.set(false)}
            onKeyDown={handleKeyDown}
            accessibilityLabel={sheetRail() ? "Changes" : `${props.peek().name || "File"} peek`}
            class="flex-row overflow-hidden rounded-(--radius-panel) corner-squircle bg-surface-popover shadow-xl border-[0.5px] border-line-overlay outline-none"
            style={{
              width: "100%",
              maxWidth: sheetRail() ? 1240 : 832,
              height: "100%",
              pointerEvents: "auto",
            }}
          >
            <If when={!narrow() && !nothingChanged() ? sheetRail() : undefined}>
              {(rail) => (
                <ChangesList
                  rail={rail()}
                  current={() => props.peek().path}
                  navigation={navigation}
                  takeKeyboard={() => dialog()?.focus()}
                />
              )}
            </If>
            <View class="flex-1 min-w-0 flex-col">
              <FilePeekHeader
                peek={props.peek}
                sheetRail={sheetRail}
                narrow={narrow}
                empty={nothingChanged}
                mode={activeMode}
                navigation={navigation}
                onSetMode={setViewMode}
                onOpenAsPane={handleOpenAsPane}
                onMore={() => openMoreMenu()}
                onClose={handleClose}
              />

              {sheetRail() && !wholeFile() ? (
                <ChangesOffline offline={sheetRail()?.().offline === true} />
              ) : (
                <FileStatusStrip testID="file-peek-status-strip" file={props.peek} />
              )}

              {nothingChanged() ? <ChangesClean folder={sheetRail()?.().rootName ?? ""} /> : null}
              <If when={!nothingChanged() && !wholeFile() ? sheetRail() : undefined}>
                {(rail) => (
                  <View class="relative flex-1">
                    <ChangesBody
                      rail={rail()}
                      current={() => props.peek().path}
                      currentPatch={() => props.peek().diffPatch}
                      navigation={navigation}
                      onSelect={(path, selection) =>
                        picked.set(selection ? { ...selection, path } : null)
                      }
                    />
                    {picked() ? (
                      <FileSelectionToolbar
                        target={props.insertTarget}
                        onSend={handleSendSelection}
                        onCopy={() => void copyText(picked()?.text ?? "", "the lines")}
                      />
                    ) : null}
                  </View>
                )}
              </If>
              <If when={!sheetRail() || (wholeFile() && !nothingChanged())}>
                <Each of={[fileKey()]} key={(key) => key}>
                  {() => (
                    <FileBody
                      partTestID={(part) =>
                        part === "diff" ? "file-peek-diff-view" : `file-peek-${part}`
                      }
                      file={props.peek}
                      mode={activeMode}
                      selection={{
                        range: selectedRange,
                        onSelect: (next) => selectedRange.set(next),
                        onSend: handleSendSelection,
                        target: props.insertTarget,
                      }}
                      onTextKeyboardChange={(next) => textKeyboard.set(next)}
                      onRevealInFinder={handleRevealInFinder}
                      onCopyPath={handleCopyPath}
                      onRetry={handleRetry}
                    />
                  )}
                </Each>
              </If>
            </View>
          </View>
        </View>
      </If>
    </>
  );
}
