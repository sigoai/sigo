import { type Accessor, computed, Text, View } from "nsh";
import type { FilePeekSliceVm } from "sigo-native";

import { StatusBadgeDot } from "../ui/index.ts";

export interface FileStatusStripProps {
  readonly testID: string;
  readonly file: Accessor<FilePeekSliceVm>;
}

interface StripContent {
  readonly live: boolean;
  readonly text: string;
  readonly right: string;
}

function stripContent(file: FilePeekSliceVm): StripContent | null {
  if (file.freshness === "deleted") {
    return {
      live: false,
      text: "This file was deleted. Showing the last version read.",
      right: "",
    };
  }
  if (file.freshness === "offline") {
    return { live: false, text: "Computer offline. Showing the last version read.", right: "" };
  }
  if (file.liveAgent) {
    return {
      live: true,
      text: `${file.liveAgent} is writing this file`,
      right: "Updated just now",
    };
  }
  if (file.truncated) {
    return {
      live: false,
      text: `Large file. Showing the first ${file.lineCount} of ${file.totalLineCount} lines.`,
      right: file.canOpenExternally ? "Open in editor to see all" : "",
    };
  }
  if (file.originLabel) {
    return {
      live: false,
      text: file.originLabel,
      right: file.highlightLine ? `Line ${file.highlightLine}` : "",
    };
  }
  return null;
}

/** What the reader has to know about the content below it, in `FilePeek` and in file panes. */
export function FileStatusStrip(props: FileStatusStripProps) {
  const strip = computed(() => stripContent(props.file()));
  const shown = computed(() => strip() !== null);
  return (
    <>
      {shown() ? (
        <View
          testID={props.testID}
          role="status"
          class="h-[28px] shrink-0 px-3.5 flex-row items-center gap-2 border-b border-line-hair"
        >
          {strip()?.live ? <StatusBadgeDot tone="active" knockoutSurface="float" /> : null}
          <Text class="flex-1 text-(--text-label) text-fg-muted truncate select-none">
            {strip()?.text ?? ""}
          </Text>
          <Text class="text-(--text-label) text-fg-subtle shrink-0 select-none">
            {strip()?.right ?? ""}
          </Text>
        </View>
      ) : null}
    </>
  );
}
