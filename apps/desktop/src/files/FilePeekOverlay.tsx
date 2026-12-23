import { type Accessor, Clipboard, computed, type Point, signal, Text, View } from "nsh";
import { type FilePeekSliceVm, SigoFiles } from "sigo-native";

import { Button, Icon, IconButton, popupMenu, StatusBadgeDot } from "../ui/index.ts";
import { formatFileInfoFooter } from "./file-helpers.ts";
import { FilePeekBody, type LineRange } from "./FilePeekBody.tsx";

export interface FilePeekOverlayProps {
  readonly peek: Accessor<FilePeekSliceVm>;
  readonly windowWidth?: Accessor<number>;
  readonly wide?: boolean;
  readonly targetTerminalName?: Accessor<string>;
  readonly initialSelectedRange?: LineRange | null;
  readonly onClose?: () => void;
  readonly onRetry?: () => void;
  readonly onSetViewMode?: (mode: "file" | "diff" | "preview") => void;
  readonly onPinAsPane?: (path: string) => void;
  readonly onSendSelection?: (reference: string) => void;
  readonly skipNativeMenuPopup?: boolean;
}

function openPeekFileExternally(): void {
  try {
    SigoFiles.openFilePeekExternally();
  } catch {
    // Non-fatal when file is remote or outside local host.
  }
}

function renderStatusStrip(peek: FilePeekSliceVm): {
  readonly live: boolean;
  readonly text: string;
  readonly right: string;
} | null {
  if (peek.kind === "gone") {
    return {
      live: false,
      text: "This file was deleted. Showing the last version read.",
      right: "",
    };
  }
  if (peek.liveAgent) {
    return {
      live: true,
      text: `${peek.liveAgent} is writing this file`,
      right: "Updated just now",
    };
  }
  if (peek.truncated) {
    return {
      live: false,
      text: `Large file. Showing the first ${peek.lineCount} of ${peek.totalLineCount} lines.`,
      right: peek.canOpenExternally ? "Open in editor to see all" : "",
    };
  }
  if (peek.originLabel) {
    const lineNote = peek.highlightLine ? `Line ${peek.highlightLine}` : "";
    return {
      live: false,
      text: peek.originLabel,
      right: lineNote,
    };
  }
  return null;
}

/**
 * Floating `FilePeek` viewer (`FilePeek.dc.html`, `FilePeekWide.dc.html`, Decision 0081,
 * `DP-083`, `DP-084`, `DU-013`, `SIGO-1112`).
 */
export function FilePeekOverlay(props: FilePeekOverlayProps) {
  const selectedRange = signal<LineRange | null>(props.initialSelectedRange ?? null);

  const isOpen = computed(() => props.peek().open);
  const isWide = computed(() => props.wide === true || (props.windowWidth?.() ?? 1440) >= 1600);
  const activeMode = computed<"file" | "diff" | "preview">(() => {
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
    const path = props.peek().resolvedPath || props.peek().path;
    try {
      SigoFiles.revealInFinder(path);
    } catch {
      // Non-fatal in standalone fixtures.
    }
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
              onSelect: openPeekFileExternally,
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
    props.onSendSelection?.(ref);
  };

  const handleKeyDown = (event: { readonly key: string; readonly meta?: boolean }) => {
    if (event.key === "Escape") {
      handleClose();
      return;
    }
    if (event.key === "Enter" && event.meta && selectedRange()) {
      handleSendSelection();
    }
  };

  return (
    <>
      {() => {
        if (!isOpen()) return null;
        const current = props.peek();
        const strip = renderStatusStrip(current);
        const showSeg = current.hasDiff || current.isMarkdown;

        return (
          <View
            testID="file-peek-overlay-container"
            class="absolute inset-0 z-30 flex-row items-center justify-center p-6"
            style={{ pointerEvents: "box-none" }}
            onKeyDown={handleKeyDown}
          >
            <View
              testID="file-peek-dialog"
              role="dialog"
              accessibilityLabel={`${current.name || "File"} peek`}
              class="flex-col overflow-hidden rounded-(--radius-panel) corner-squircle bg-surface-popover border border-line-overlay"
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
                  name={current.kind === "image" ? "image" : "file-code"}
                  size="md"
                  tone="muted"
                />
                <View class="flex-1 flex-col min-w-0">
                  <Text
                    testID="file-peek-title"
                    class="text-(--text-body-sm) font-semibold text-fg truncate select-none"
                  >
                    {current.name}
                  </Text>
                  {current.dir.length > 0 ? (
                    <Text class="text-(--text-label) text-fg-subtle truncate select-none">
                      {current.dir}
                    </Text>
                  ) : null}
                </View>

                {current.hasDiff ? (
                  <View
                    testID="file-peek-diff-counts"
                    accessibilityLabel={`${current.added} lines added, ${current.removed} removed`}
                    class="flex-row items-center gap-1.5 shrink-0"
                  >
                    <Text class="text-(--text-label) font-mono text-fg-diff-added select-none">
                      {`+${current.added}`}
                    </Text>
                    <Text class="text-(--text-label) font-mono text-fg-diff-removed select-none">
                      {`-${current.removed}`}
                    </Text>
                  </View>
                ) : null}

                {showSeg ? (
                  <View
                    role="tablist"
                    accessibilityLabel="File view"
                    class="h-[26px] p-0.5 flex-row items-center gap-0.5 rounded-(--radius-capsule) bg-fill-segment shrink-0"
                  >
                    {(current.isMarkdown
                      ? [
                          { id: "preview" as const, label: "Preview" },
                          { id: "file" as const, label: "Source" },
                        ]
                      : [
                          { id: "file" as const, label: "File" },
                          { id: "diff" as const, label: "Diff" },
                        ]
                    ).map((seg) => (
                      <View
                        testID={`file-peek-tab-${seg.id}`}
                        role="tab"
                        accessibilityLabel={seg.label}
                        class={
                          activeMode() === seg.id
                            ? "h-[22px] px-2.5 items-center justify-center rounded-(--radius-capsule) bg-fill-segment-on cursor-default select-none"
                            : "h-[22px] px-2.5 items-center justify-center rounded-(--radius-capsule) cursor-default select-none"
                        }
                        onPress={() => setViewMode(seg.id)}
                      >
                        <Text class="text-(--text-label) font-medium text-fg select-none">
                          {seg.label}
                        </Text>
                      </View>
                    ))}
                  </View>
                ) : null}

                {current.canPinAsPane ? (
                  <Button
                    testID="file-peek-open-as-pane"
                    size="sm"
                    variant="secondary"
                    accessibilityLabel="Open as pane"
                    onPress={() => props.onPinAsPane?.(current.resolvedPath || current.path)}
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

              {strip ? (
                <View
                  testID="file-peek-status-strip"
                  role="status"
                  class="h-[28px] shrink-0 px-3.5 flex-row items-center gap-2 border-b border-line-hair"
                >
                  {strip.live ? <StatusBadgeDot tone="active" knockoutSurface="float" /> : null}
                  <Text class="flex-1 text-(--text-label) text-fg-muted truncate select-none">
                    {strip.text}
                  </Text>
                  {strip.right.length > 0 ? (
                    <Text class="text-(--text-label) text-fg-subtle shrink-0 select-none">
                      {strip.right}
                    </Text>
                  ) : null}
                </View>
              ) : null}

              <FilePeekBody
                peek={current}
                activeMode={activeMode()}
                wide={isWide()}
                selectedRange={selectedRange}
                onSelectRange={(next) => selectedRange.set(next)}
                onSendSelection={handleSendSelection}
                onRevealInFinder={handleRevealInFinder}
                onCopyPath={handleCopyPath}
                onRetry={handleRetry}
                {...(props.targetTerminalName
                  ? { targetTerminalName: props.targetTerminalName }
                  : {})}
              />

              <View
                testID="file-peek-footer"
                class="h-[30px] shrink-0 px-3.5 flex-row items-center justify-between border-t border-line-hair"
              >
                <View class="flex-row items-center gap-3">
                  <Text class="text-(--text-label) text-fg-subtle select-none">Esc Close</Text>
                  {current.canPinAsPane ? (
                    <Text class="text-(--text-label) text-fg-subtle select-none">
                      Return Open as pane
                    </Text>
                  ) : null}
                </View>
                <Text
                  testID="file-peek-info"
                  class="text-(--text-label) text-fg-subtle select-none"
                >
                  {formatFileInfoFooter(current)}
                </Text>
              </View>
            </View>
          </View>
        );
      }}
    </>
  );
}
