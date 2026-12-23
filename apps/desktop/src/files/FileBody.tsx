import { type Accessor, Clipboard, computed, signal, View } from "nsh";
import { DiffView } from "nsh/base";
import type { FilePeekSliceVm } from "sigo-native";

import { formatFileSize } from "./file-helpers.ts";
import { FileCode, type TextKeyboard } from "./FileCode.tsx";
import { FileImage } from "./FileImage.tsx";
import { FileMarkdown } from "./FileMarkdown.tsx";
import { FileSelectionToolbar, type LineRange } from "./FileSelectionToolbar.tsx";
import { FileStop } from "./FileStop.tsx";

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
    readonly target: Accessor<string | null>;
    readonly onSend: () => void;
  };
  readonly onTextKeyboardChange?: (keyboard: TextKeyboard) => void;
  readonly onRetry: () => void;
  readonly onRevealInFinder: () => void;
  readonly onCopyPath: () => void;
}

type BodyView = "loading" | "error" | "binary" | "image" | "badImage" | "diff" | "preview" | "code";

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
  /** The image whose bytes could not be drawn. The next version of the file gets a new try. */
  const badImage = signal<number | null>(null);
  const view = computed(() => {
    const shown = bodyView(props.file(), props.mode());
    return shown === "image" && badImage() !== null && badImage() === props.file().imageId
      ? "badImage"
      : shown;
  });

  return (
    <View class="relative flex-1 overflow-hidden">
      {view() === "loading" ? (
        <LoadingState testID={props.partTestID("loading")} />
      ) : view() === "error" ? (
        <FileStop
          testID={props.partTestID("error")}
          role="alert"
          title="Could not open this file"
          text={props.file().error ?? ""}
          action={{
            testID: props.partTestID("error-retry"),
            label: "Try again",
            onPress: props.onRetry,
          }}
        />
      ) : view() === "binary" ? (
        <NoPreview
          {...props}
          part="binary"
          title="This file has no preview"
          text={`It is not text or an image. ${formatFileSize(props.file().sizeBytes)}`}
        />
      ) : view() === "badImage" ? (
        <NoPreview
          {...props}
          part="image-error"
          title="This image can't be shown"
          text="It is damaged, or in a format Sigo can't read."
        />
      ) : view() === "image" ? (
        <FileImage
          testID={props.partTestID("image")}
          file={props.file}
          onUnreadable={() => badImage.set(props.file().imageId ?? null)}
        />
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
        <FileMarkdown testID={props.partTestID("markdown")} file={props.file} />
      ) : (
        <FileCode
          testID={props.partTestID("code")}
          file={props.file}
          {...(props.selection && { selection: props.selection })}
          {...(props.onTextKeyboardChange && { onKeyboardChange: props.onTextKeyboardChange })}
        />
      )}
      {props.selection?.range() ? (
        <FileSelectionToolbar
          target={() => props.selection?.target() ?? null}
          onSend={() => props.selection?.onSend()}
          onCopy={() => {
            const range = props.selection?.range();
            if (!range) return;
            const snippet = props
              .file()
              .content.split("\n")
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

interface NoPreviewProps extends FileBodyProps {
  readonly part: "binary" | "image-error";
  readonly title: string;
  readonly text: string;
}

function NoPreview(props: NoPreviewProps) {
  const canReveal = computed(() => props.file().canOpenExternally);
  return (
    <FileStop
      testID={props.partTestID(props.part)}
      role="status"
      title={props.title}
      text={props.text}
      action={
        canReveal()
          ? {
              testID: props.partTestID(`${props.part}-reveal`),
              label: "Show in Finder",
              onPress: props.onRevealInFinder,
            }
          : {
              testID: props.partTestID(`${props.part}-copy`),
              label: "Copy path",
              onPress: props.onCopyPath,
            }
      }
    />
  );
}
