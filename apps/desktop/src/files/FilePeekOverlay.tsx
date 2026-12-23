import {
  type Accessor,
  cleanup,
  Clipboard,
  computed,
  effect,
  type KeyEvent,
  keymap,
  type Point,
  signal,
  Text,
  View,
  type ViewRef,
} from "nsh";
import { type FilePeekSliceVm, type FilesRailSliceVm, SigoFiles } from "sigo-native";

import { Button, Icon, IconButton, popupMenu } from "../ui/index.ts";
import { fileViewTabs, formatFileInfoFooter } from "./file-helpers.ts";
import { FileBody, type FileViewMode } from "./FileBody.tsx";
import type { TextKeyboard } from "./FileCode.tsx";
import { FILE_PEEK_KEYS, readFileKey } from "./files-keyboard.ts";
import { type FilesNavigation, moveSelection, nativeFilesNavigation } from "./files-navigation.ts";
import type { LineRange } from "./FileSelectionToolbar.tsx";
import { FileStatusStrip } from "./FileStatusStrip.tsx";
import { type ListKeyboard, listKeyboard } from "./list-keyboard.ts";
import { openInEditor, revealInFinder } from "./local-file-actions.ts";
import { insertReference, openAsPane } from "./terminal-actions.ts";

export interface FilePeekOverlayProps {
  readonly peek: Accessor<FilePeekSliceVm>;
  /** The Files rail, whose list the arrow keys move through. */
  readonly rail?: Accessor<FilesRailSliceVm> | undefined;
  readonly navigation?: FilesNavigation;
  /** Gives the keyboard to the focused terminal when the peek closes. */
  readonly onFocusTerminal?: () => void;
  readonly windowWidth?: Accessor<number>;
  readonly wide?: boolean;
  /** Terminal that the selected lines go to, `null` when there is none. */
  readonly insertTarget: Accessor<string | null>;
  readonly initialSelectedRange?: LineRange | null;
  readonly onClose?: () => void;
  readonly onRetry?: () => void;
  readonly onSetViewMode?: (mode: "file" | "diff" | "preview") => void;
  readonly skipNativeMenuPopup?: boolean;
}

/**
 * Floating `FilePeek` viewer (`FilePeek.dc.html`, `FilePeekWide.dc.html`, Decision 0081,
 * `DP-083`, `DP-084`, `DU-013`, `SIGO-1112`).
 */
export function FilePeekOverlay(props: FilePeekOverlayProps) {
  const selectedRange = signal<LineRange | null>(props.initialSelectedRange ?? null);

  const isOpen = computed(() => props.peek().open);
  const isWide = computed(() => props.wide === true || (props.windowWidth?.() ?? 1440) >= 1600);
  const isDeleted = computed(() => props.peek().freshness === "deleted");
  const canPin = computed(
    () => props.peek().canPinAsPane && !isDeleted() && props.peek().kind !== "binary",
  );
  const tabs = computed(() => fileViewTabs(props.peek()));
  /** Another file starts at its top; a new version of the same file keeps its place. */
  const fileKey = computed(() => `${props.peek().environmentId}:${props.peek().resolvedPath}`);
  // Lines selected in one file say nothing about the next one.
  let selectedIn = fileKey();
  effect(() => {
    const key = fileKey();
    if (key === selectedIn) return;
    selectedIn = key;
    selectedRange.set(null);
  });
  const activeMode = computed<FileViewMode>(() => {
    const raw = props.peek().viewMode;
    if (raw === "diff") return "diff";
    if (raw === "preview") return "preview";
    return "file";
  });

  const handleClose = () => {
    selectedRange.set(null);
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
    const path = props.peek().resolvedPath || props.peek().path;
    void Clipboard.writeText(path).catch(() => {
      // Non-fatal in headless tests.
    });
  };

  const openMoreMenu = (at?: Point) => {
    const current = props.peek();
    const items = [
      {
        id: "peek-copy-path",
        label: "Copy path",
        shortcut: "Alt+Cmd+C",
        onSelect: handleCopyPath,
      },
      {
        id: "peek-copy-relative",
        label: "Copy relative path",
        onSelect: () => {
          void Clipboard.writeText(current.path).catch(() => {
            // Non-fatal in headless tests.
          });
        },
      },
      ...(current.canOpenExternally
        ? [
            { type: "separator" as const },
            {
              id: "peek-open-externally",
              label: "Open in editor",
              onSelect: () => openInEditor(current.resolvedPath || current.path),
            },
            {
              id: "peek-reveal-finder",
              label: "Reveal in Finder",
              onSelect: handleRevealInFinder,
            },
          ]
        : []),
    ];
    void popupMenu(items, {
      menuId: "file-peek-more-menu",
      ...(at !== undefined && { at }),
      ...(props.skipNativeMenuPopup === true && { skipNativePopup: true }),
    });
  };

  const handleSendSelection = () => {
    const range = selectedRange();
    if (!range) return;
    const current = props.peek();
    const ref =
      range.start === range.end
        ? `${current.path}:${range.start}`
        : `${current.path}:${range.start}-${range.end}`;
    insertReference(current, ref);
  };

  // A click on a terminal takes the keyboard there, and the chord still belongs to the selection.
  const canSend = computed(
    () => isOpen() && selectedRange() !== null && props.insertTarget() !== null,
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
        moveSelection(rail, key.to, true, props.navigation ?? nativeFilesNavigation);
      }
    }
  };

  return (
    <>
      <If when={isOpen()}>
        <View
          testID="file-peek-overlay-container"
          class="absolute inset-0 z-30 flex-row items-center justify-center p-6"
          style={{ pointerEvents: "box-none" }}
        >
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
            accessibilityLabel={`${props.peek().name || "File"} peek`}
            class="flex-col overflow-hidden rounded-(--radius-panel) corner-squircle bg-surface-popover border border-line-overlay outline-none"
            style={{
              width: isWide() ? 1160 : 820,
              maxWidth: "92%",
              height: "84%",
              pointerEvents: "auto",
            }}
          >
            <View
              testID="file-peek-header"
              class="h-[48px] shrink-0 flex-row items-center gap-2 pl-3.5 pr-2 border-b border-line-hair"
            >
              <Icon
                name={props.peek().kind === "image" ? "image" : "file-code"}
                size="md"
                tone="muted"
              />
              <View class="flex-1 flex-col min-w-0">
                <Text
                  testID="file-peek-title"
                  class={
                    isDeleted()
                      ? "text-(--text-body-sm) font-semibold text-fg-muted line-through truncate select-none"
                      : "text-(--text-body-sm) font-semibold text-fg truncate select-none"
                  }
                >
                  {props.peek().name}
                </Text>
                {props.peek().dir.length > 0 ? (
                  <Text class="text-(--text-label) text-fg-subtle truncate select-none">
                    {props.peek().dir}
                  </Text>
                ) : null}
              </View>

              {props.peek().hasDiff ? (
                <View
                  testID="file-peek-diff-counts"
                  accessibilityLabel={`${props.peek().added} lines added, ${props.peek().removed} removed`}
                  class="flex-row items-center gap-1.5 shrink-0"
                >
                  <Text class="text-(--text-label) font-mono text-fg-diff-added select-none">
                    {`+${props.peek().added}`}
                  </Text>
                  <Text class="text-(--text-label) font-mono text-fg-diff-removed select-none">
                    {`-${props.peek().removed}`}
                  </Text>
                </View>
              ) : null}

              {tabs().length > 0 ? (
                <View
                  role="tablist"
                  accessibilityLabel="File view"
                  class="h-[26px] p-0.5 flex-row items-center gap-0.5 rounded-(--radius-capsule) bg-fill-segment shrink-0"
                >
                  <Each of={tabs()} key={(tab) => tab.id}>
                    {(tab) => (
                      <View
                        testID={`file-peek-tab-${tab().id}`}
                        role="tab"
                        accessibilityLabel={tab().label}
                        class={
                          activeMode() === tab().id
                            ? "h-[22px] px-2.5 items-center justify-center rounded-(--radius-capsule) bg-fill-segment-on cursor-default select-none"
                            : "h-[22px] px-2.5 items-center justify-center rounded-(--radius-capsule) cursor-default select-none"
                        }
                        onPress={() => setViewMode(tab().id)}
                      >
                        <Text class="text-(--text-label) font-medium text-fg select-none">
                          {tab().label}
                        </Text>
                      </View>
                    )}
                  </Each>
                </View>
              ) : null}

              {canPin() ? (
                <Button
                  testID="file-peek-open-as-pane"
                  size="sm"
                  variant="secondary"
                  accessibilityLabel="Open as pane"
                  onPress={handleOpenAsPane}
                >
                  Open as pane
                </Button>
              ) : null}

              <IconButton
                testID="file-peek-more-actions"
                icon="more-horizontal"
                size="sm"
                variant="ghost"
                accessibilityLabel="More actions"
                onPress={() => openMoreMenu()}
              />

              <IconButton
                testID="file-peek-close"
                icon="x"
                size="sm"
                variant="ghost"
                accessibilityLabel="Close peek"
                onPress={handleClose}
              />
            </View>

            <FileStatusStrip testID="file-peek-status-strip" file={props.peek} />

            <Each of={[fileKey()]} key={(key) => key}>
              {() => (
                <FileBody
                  partTestID={(part) =>
                    part === "diff" ? "file-peek-diff-view" : `file-peek-${part}`
                  }
                  file={props.peek}
                  mode={activeMode}
                  wide={isWide}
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

            <View
              testID="file-peek-footer"
              class="h-[30px] shrink-0 px-3.5 flex-row items-center justify-between border-t border-line-hair"
            >
              <View class="flex-row items-center gap-3">
                <Text class="text-(--text-label) text-fg-subtle select-none">Esc Close</Text>
                {canPin() ? (
                  <Text class="text-(--text-label) text-fg-subtle select-none">
                    Return Open as pane
                  </Text>
                ) : null}
              </View>
              <Text testID="file-peek-info" class="text-(--text-label) text-fg-subtle select-none">
                {formatFileInfoFooter(props.peek())}
              </Text>
            </View>
          </View>
        </View>
      </If>
    </>
  );
}
