import { type Accessor, Clipboard, computed, Image, Text, View } from "nsh";
import { DiffView } from "nsh/base";
import type { FilePeekSliceVm } from "sigo-native";

import { Button, Scroll } from "../ui/index.ts";
import { formatFileSize } from "./file-helpers.ts";
import { FileReadError } from "./FileReadError.tsx";
import { FileSelectionToolbar, type LineRange } from "./FileSelectionToolbar.tsx";

const LOADING_BARS = [72, 58, 84, 46, 68, 90, 52, 64] as const;

export type FileViewMode = "file" | "diff" | "preview";

export interface FileBodyProps {
  /** Names the test id of one part, such as `code` or `loading`. */
  readonly partTestID: (part: string) => string;
  readonly file: Accessor<FilePeekSliceVm>;
  readonly mode: Accessor<FileViewMode>;
  readonly wide?: Accessor<boolean>;
  /** Without it the lines cannot be selected. */
  readonly selection?: {
    readonly range: Accessor<LineRange | null>;
    readonly onSelect: (range: LineRange | null) => void;
    readonly targetTerminalName?: Accessor<string>;
    readonly onSend: () => void;
  };
  readonly onRetry: () => void;
  readonly onRevealInFinder: () => void;
  readonly onCopyPath: () => void;
}

type BodyView = "loading" | "error" | "binary" | "image" | "diff" | "preview" | "code";

function bodyView(file: FilePeekSliceVm, mode: FileViewMode): BodyView {
  if (file.kind === "loading") return "loading";
  if (file.kind === "binary") return "binary";
  if (mode === "diff" && file.hasDiff && file.freshness !== "deleted") return "diff";
  if (file.kind === "error") return "error";
  if (file.kind === "image") return "image";
  return mode === "preview" && file.isMarkdown ? "preview" : "code";
}

/**
 * The content of a file and every state it can be in, shared by `FilePeek` and file panes
 * (`FilePeek.dc.html`). Only the parts whose data changed update, so a file that changes on disk
 * keeps its scroll position.
 */
export function FileBody(props: FileBodyProps) {
  const view = computed(() => bodyView(props.file(), props.mode()));
  const lines = computed(() => {
    const { content } = props.file();
    return content.length > 0 ? content.split("\n") : [];
  });

  return (
    <View class="relative flex-1 overflow-hidden">
      {view() === "loading" ? (
        <LoadingState testID={props.partTestID("loading")} />
      ) : view() === "error" ? (
        <FileReadError
          testID={props.partTestID("error")}
          detail={props.file().error ?? ""}
          onRetry={props.onRetry}
        />
      ) : view() === "binary" ? (
        <BinaryState {...props} />
      ) : view() === "image" ? (
        <ImageState testID={props.partTestID("image")} file={props.file} />
      ) : view() === "diff" ? (
        <DiffView
          testID={props.partTestID("diff")}
          patch={props.file().diffPatch}
          language={props.file().name}
          layout={props.wide?.() ? "split" : "unified"}
          lineNumbers
          highlighting
          class="flex-1"
          onLineSelectionChange={(event) => {
            props.selection?.onSelect(
              event.range ? { start: event.range.start, end: event.range.end } : null,
            );
          }}
        />
      ) : view() === "preview" ? (
        <MarkdownState testID={props.partTestID("markdown")} lines={lines} />
      ) : (
        <CodeState {...props} lines={lines} />
      )}
      {props.selection?.range() ? (
        <FileSelectionToolbar
          targetTerminalName={() => props.selection?.targetTerminalName?.() || "terminal"}
          onSend={() => props.selection?.onSend()}
          onCopy={() => {
            const range = props.selection?.range();
            if (!range) return;
            const snippet = lines()
              .slice(range.start - 1, range.end)
              .join("\n");
            void Clipboard.writeText(snippet).catch(() => {
              // Non-fatal in headless tests.
            });
          }}
        />
      ) : null}
    </View>
  );
}

function LoadingState(props: { readonly testID: string }) {
  return (
    <View
      testID={props.testID}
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
  );
}

function BinaryState(props: FileBodyProps) {
  return (
    <View
      testID={props.partTestID("binary")}
      role="status"
      class="flex-1 flex-col items-center justify-center gap-1 p-6"
    >
      <Text class="text-(--text-body-sm) font-medium text-fg select-none">
        Binary file, no preview
      </Text>
      <Text class="text-(--text-label) text-fg-muted select-none">
        {`${props.file().name} · ${formatFileSize(props.file().sizeBytes)}`}
      </Text>
      <View class="flex-row items-center gap-2 pt-3">
        {props.file().canOpenExternally ? (
          <Button
            testID={props.partTestID("binary-reveal")}
            size="sm"
            variant="secondary"
            accessibilityLabel="Reveal in Finder"
            onPress={props.onRevealInFinder}
          >
            Reveal in Finder
          </Button>
        ) : null}
        <Button
          testID={props.partTestID("binary-copy")}
          size="sm"
          variant="secondary"
          accessibilityLabel="Copy path"
          onPress={props.onCopyPath}
        >
          Copy path
        </Button>
      </View>
    </View>
  );
}

function ImageState(props: { readonly testID: string; readonly file: Accessor<FilePeekSliceVm> }) {
  const canShow = computed(() => props.file().isLocal && props.file().resolvedPath.length > 0);
  return (
    <View testID={props.testID} class="flex-1 items-center justify-center p-8 bg-surface-pane">
      {canShow() ? (
        <Image
          src={`file://${props.file().resolvedPath}`}
          accessibilityLabel={`Preview of ${props.file().name}`}
          class="max-w-full max-h-full rounded-(--radius-row)"
        />
      ) : (
        <Text class="text-(--text-body-sm) text-fg-muted select-none">
          {`Preview of ${props.file().name}`}
        </Text>
      )}
    </View>
  );
}

function MarkdownState(props: { readonly testID: string; readonly lines: Accessor<string[]> }) {
  return (
    <Scroll testID={props.testID} class="flex-1 px-7 py-5">
      <View class="flex-col gap-2">
        <Each of={props.lines()} key={(_, idx) => `md-${idx}`}>
          {(line) => (
            <>
              {() => {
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
            </>
          )}
        </Each>
      </View>
    </Scroll>
  );
}

function CodeState(props: FileBodyProps & { readonly lines: Accessor<string[]> }) {
  const isMarked = (lineNo: number) => {
    const range = props.selection?.range();
    return (
      props.file().highlightLine === lineNo ||
      (range !== null && range !== undefined && lineNo >= range.start && lineNo <= range.end)
    );
  };
  const pressLine = (lineNo: number) => {
    if (!props.selection) return;
    const prev = props.selection.range();
    if (prev && prev.start === lineNo && prev.end === lineNo) {
      props.selection.onSelect(null);
    } else if (prev && lineNo > prev.start) {
      props.selection.onSelect({ start: prev.start, end: lineNo });
    } else {
      props.selection.onSelect({ start: lineNo, end: lineNo });
    }
  };
  const textClass = computed(() =>
    props.file().freshness === "deleted"
      ? "flex-1 font-mono text-(--text-body-sm) text-fg-subtle"
      : "flex-1 font-mono text-(--text-body-sm) text-fg",
  );

  return (
    <Scroll testID={props.partTestID("code")} class="flex-1 py-2">
      <View class="flex-col">
        <Each of={props.lines()} key={(_, idx) => `ln-${idx}`}>
          {(line, idx) => (
            <View
              testID={props.partTestID(`line-${idx() + 1}`)}
              class={
                isMarked(idx() + 1)
                  ? "flex-row items-start px-3 py-0.5 bg-fill-selected"
                  : "flex-row items-start px-3 py-0.5"
              }
              {...(props.selection && { onPress: () => pressLine(idx() + 1) })}
            >
              <Text class="w-[40px] pr-3 text-right font-mono text-(--text-label) text-fg-subtle select-none shrink-0">
                {`${idx() + 1}`}
              </Text>
              <Text class={textClass()}>{line().length > 0 ? line() : " "}</Text>
            </View>
          )}
        </Each>
      </View>
    </Scroll>
  );
}
