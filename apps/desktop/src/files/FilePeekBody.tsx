import { type Accessor, Clipboard, Image, Text, View } from "nsh";
import { DiffView } from "nsh/base";
import type { FilePeekSliceVm } from "sigo-native";

import { Button, Scroll } from "../ui/index.ts";
import { formatFileSize } from "./file-helpers.ts";

const LOADING_BARS = [72, 58, 84, 46, 68, 90, 52, 64] as const;

export interface LineRange {
  readonly start: number;
  readonly end: number;
}

export interface FilePeekBodyProps {
  readonly peek: FilePeekSliceVm;
  readonly activeMode: "file" | "diff" | "preview";
  readonly wide: boolean;
  readonly selectedRange: Accessor<LineRange | null>;
  readonly onSelectRange: (range: LineRange | null) => void;
  readonly targetTerminalName?: Accessor<string>;
  readonly onSendSelection: () => void;
  readonly onRevealInFinder: () => void;
  readonly onCopyPath: () => void;
}

export function FilePeekBody(props: FilePeekBodyProps) {
  const current = props.peek;
  const lines = current.content.length > 0 ? current.content.split("\n") : [];
  const sel = props.selectedRange();

  return (
    <View class="relative flex-1 overflow-hidden">
      {current.kind === "loading" ? (
        <View
          testID="file-peek-loading"
          role="status"
          accessibilityLabel="Reading file from the computer"
          class="flex-1 flex-col gap-3 px-14 pt-4"
        >
          <Each of={LOADING_BARS} key={(w) => `bar-${w}`}>
            {(w) => (
              <View
                class="h-[14px] rounded-(--radius-row) bg-fill-regular"
                style={{ width: `${w()}%` }}
              />
            )}
          </Each>
        </View>
      ) : current.kind === "binary" ? (
        <View
          testID="file-peek-binary"
          role="status"
          class="flex-1 flex-col items-center justify-center gap-1 p-6"
        >
          <Text class="text-(--text-body-sm) font-medium text-fg select-none">
            Binary file, no preview
          </Text>
          <Text class="text-(--text-label) text-fg-muted select-none">
            {`${current.name} · ${formatFileSize(current.sizeBytes)}`}
          </Text>
          <View class="flex-row items-center gap-2 pt-3">
            {current.canOpenExternally ? (
              <Button
                testID="file-peek-binary-reveal"
                size="sm"
                variant="secondary"
                accessibilityLabel="Reveal in Finder"
                onPress={props.onRevealInFinder}
              >
                Reveal in Finder
              </Button>
            ) : null}
            <Button
              testID="file-peek-binary-copy"
              size="sm"
              variant="secondary"
              accessibilityLabel="Copy path"
              onPress={props.onCopyPath}
            >
              Copy path
            </Button>
          </View>
        </View>
      ) : current.kind === "image" ? (
        <View
          testID="file-peek-image"
          class="flex-1 items-center justify-center p-8 bg-surface-pane"
        >
          {current.resolvedPath.length > 0 ? (
            <Image
              src={`file://${current.resolvedPath}`}
              accessibilityLabel={`Preview of ${current.name}`}
              class="max-w-full max-h-full rounded-(--radius-row)"
            />
          ) : (
            <Text class="text-(--text-body-sm) text-fg-muted select-none">
              {`Preview of ${current.name}`}
            </Text>
          )}
        </View>
      ) : props.activeMode === "diff" && current.hasDiff ? (
        <DiffView
          testID="file-peek-diff-view"
          patch={current.diffPatch}
          language={current.name}
          layout={props.wide ? "split" : "unified"}
          lineNumbers
          highlighting
          class="flex-1"
          onLineSelectionChange={(event) => {
            if (!event.range) {
              props.onSelectRange(null);
            } else {
              props.onSelectRange({
                start: event.range.start,
                end: event.range.end,
              });
            }
          }}
        />
      ) : props.activeMode === "preview" && current.isMarkdown ? (
        <Scroll testID="file-peek-markdown" class="flex-1 px-7 py-5">
          <View class="flex-col gap-2">
            <Each of={lines} key={(_, idx) => `md-${idx}`}>
              {(line) => {
                const text = line();
                if (text.startsWith("# ")) {
                  return (
                    <Text class="text-(--text-title) font-semibold text-fg pt-1">
                      {text.slice(2)}
                    </Text>
                  );
                }
                if (text.startsWith("## ")) {
                  return (
                    <Text class="text-(--text-body) font-semibold text-fg pt-3">
                      {text.slice(3)}
                    </Text>
                  );
                }
                if (text.startsWith("- ")) {
                  return (
                    <Text class="text-(--text-body-sm) text-fg pl-3">{`• ${text.slice(2)}`}</Text>
                  );
                }
                return (
                  <Text class="text-(--text-body-sm) text-fg-muted">
                    {text.length > 0 ? text : " "}
                  </Text>
                );
              }}
            </Each>
          </View>
        </Scroll>
      ) : (
        <Scroll testID="file-peek-code" class="flex-1 py-2">
          <View class="flex-col">
            <Each of={lines} key={(_, idx) => `ln-${idx}`}>
              {(line, idx) => {
                const lineNo = idx() + 1;
                const isHighlighted = current.highlightLine === lineNo;
                const isSelected = sel !== null && lineNo >= sel.start && lineNo <= sel.end;
                return (
                  <View
                    testID={`file-peek-line-${lineNo}`}
                    class={
                      isSelected || isHighlighted
                        ? "flex-row items-start px-3 py-0.5 bg-fill-selected"
                        : "flex-row items-start px-3 py-0.5"
                    }
                    onPress={() => {
                      const prev = props.selectedRange();
                      if (prev && prev.start === lineNo && prev.end === lineNo) {
                        props.onSelectRange(null);
                      } else if (prev && lineNo > prev.start) {
                        props.onSelectRange({ start: prev.start, end: lineNo });
                      } else {
                        props.onSelectRange({ start: lineNo, end: lineNo });
                      }
                    }}
                  >
                    <Text class="w-[40px] pr-3 text-right font-mono text-(--text-label) text-fg-subtle select-none shrink-0">
                      {`${lineNo}`}
                    </Text>
                    <Text class="flex-1 font-mono text-(--text-body-sm) text-fg">
                      {line().length > 0 ? line() : " "}
                    </Text>
                  </View>
                );
              }}
            </Each>
          </View>
        </Scroll>
      )}

      {sel ? (
        <View
          testID="file-peek-selection-toolbar"
          role="toolbar"
          accessibilityLabel="Selection actions"
          class="absolute right-4 bottom-4 p-1 flex-row items-center gap-1 rounded-(--radius-capsule) bg-surface-popover border border-line-overlay"
        >
          <Button
            testID="file-peek-send-selection"
            size="sm"
            variant="primary"
            accessibilityLabel={`Send to ${props.targetTerminalName?.() || "terminal"}`}
            onPress={props.onSendSelection}
          >
            {`Send to ${props.targetTerminalName?.() || "terminal"}`}
          </Button>
          <Button
            testID="file-peek-copy-selection"
            size="sm"
            variant="ghost"
            accessibilityLabel="Copy selection"
            onPress={() => {
              const snippet = lines.slice(sel.start - 1, sel.end).join("\n");
              void Clipboard.writeText(snippet).catch(() => {
                // Non-fatal in headless tests.
              });
            }}
          >
            Copy
          </Button>
        </View>
      ) : null}
    </View>
  );
}
