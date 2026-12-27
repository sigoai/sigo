import {
  cutLinesText,
  DIFF_ABOUT,
  fileCountLabel,
  fileName,
  folderName,
  noLinesText,
  type ReviewDiffLine,
  type ReviewDiffView,
  type ReviewFileView,
} from "@sigo/bots/contract";
import { FlatList, Text, View } from "react-native";

import { Skeleton } from "../../primitives/skeleton/Skeleton.tsx";
import { CardMissing, CardProblem, CardSmallButton, LineCounts } from "./cardParts.tsx";

type WaitingFile = Extract<ReviewFileView, { readonly reading: boolean }>;

function canShow(file: ReviewFileView): file is WaitingFile {
  return "reading" in file;
}

type DiffRow =
  | { readonly kind: "file"; readonly key: string; readonly file: ReviewFileView }
  | { readonly kind: "gap"; readonly key: string }
  | { readonly kind: "line"; readonly key: string; readonly line: ReviewDiffLine }
  | { readonly kind: "cut"; readonly key: string; readonly path: string; readonly count: number };

/** One row for each line, so that only the lines near the screen are drawn. */
function diffRows(files: readonly ReviewFileView[]): DiffRow[] {
  return files.flatMap((file): DiffRow[] => {
    const head: DiffRow = { kind: "file", key: file.path, file };
    if (file.kind !== "lines") return [head];
    return [
      head,
      ...file.hunks.flatMap((hunk, part): DiffRow[] => [
        ...(part > 0 ? [{ kind: "gap" as const, key: `${file.path}:${part}` }] : []),
        ...hunk.lines.map((line, index) => ({
          kind: "line" as const,
          key: `${file.path}:${part}:${index}`,
          line,
        })),
      ]),
      ...(file.cutLines > 0
        ? [{ kind: "cut" as const, key: `${file.path}:cut`, path: file.path, count: file.cutLines }]
        : []),
    ];
  });
}

/** Everything that a revision changed, as one diff that Sigo took itself: a page of its own, whose bar the host gives. */
export function ReviewChanges({
  revision,
  diff,
  onRetry,
  onShowFile,
}: {
  readonly revision: number;
  readonly diff: ReviewDiffView;
  readonly onRetry: () => void;
  /** Shows the lines of a file that waits for it, or the rest of them. */
  readonly onShowFile: (path: string) => void;
}) {
  const head = (
    <View className="gap-1 px-[18px] pb-2 pt-4">
      <View className="flex-row flex-wrap items-center gap-x-3">
        <Text accessibilityRole="header" className="text-title-lg font-semibold text-fg">
          {`Changes in r${revision}`}
        </Text>
        {diff.state === "ready" && (
          <View className="flex-row items-center gap-1.5">
            <Text className="text-callout text-fg">{fileCountLabel(diff.fileCount)}</Text>
            <LineCounts added={diff.added} removed={diff.removed} />
          </View>
        )}
      </View>
      <Text className="text-body text-fg-muted">{DIFF_ABOUT}</Text>
      {diff.state === "ready" && diff.missing && <CardMissing lines={diff.missing} />}
    </View>
  );
  if (diff.state === "ready")
    return (
      <FlatList
        className="flex-1 bg-surface-card"
        data={diffRows(diff.files)}
        keyExtractor={({ key }) => key}
        ListHeaderComponent={head}
        renderItem={({ item }) => <Row row={item} onShowFile={onShowFile} />}
      />
    );
  return (
    <View className="bg-surface-card pb-4">
      {head}
      {diff.state === "failed" ? (
        <View className="px-[18px]">
          <CardProblem>{`The changes could not be read. ${diff.reason}`}</CardProblem>
          <CardSmallButton onPress={onRetry}>Try again</CardSmallButton>
        </View>
      ) : (
        <View accessible accessibilityLabel="Loading the changes" className="gap-3 px-[18px] pt-3">
          <Skeleton className="h-4 w-1/3" />
          <Skeleton className="h-3.5 w-3/4" />
          <Skeleton className="h-3.5 w-3/5" />
          <Skeleton className="h-3.5 w-2/3" />
          <Skeleton className="mt-3 h-4 w-1/3" />
          <Skeleton className="h-3.5 w-4/5" />
        </View>
      )}
    </View>
  );
}

const LINE = {
  add: { row: "bg-fill-diff-added", text: "text-fg-diff-added", mark: "+", name: "Added: " },
  remove: {
    row: "bg-fill-diff-removed",
    text: "text-fg-diff-removed",
    mark: "\u2212",
    name: "Removed: ",
  },
  context: { row: "", text: "text-fg", mark: " ", name: "" },
} as const;

function Row({
  row,
  onShowFile,
}: {
  readonly row: DiffRow;
  readonly onShowFile: (path: string) => void;
}) {
  if (row.kind === "gap") return <View className="h-3" />;
  if (row.kind === "cut")
    return (
      <View className="px-[18px] py-2">
        <Text className="text-label text-fg-muted">{cutLinesText(row.count)}</Text>
        <CardSmallButton onPress={() => onShowFile(row.path)}>Show it</CardSmallButton>
      </View>
    );
  if (row.kind === "line") {
    const look = LINE[row.line.kind];
    return (
      <View
        accessible
        accessibilityLabel={`${look.name}${row.line.text}`}
        className={`flex-row gap-2 px-[18px] ${look.row}`}
      >
        <Text className={`w-3 font-mono text-label ${look.text}`}>{look.mark}</Text>
        <Text className="min-w-0 flex-1 font-mono text-label text-fg">{row.line.text}</Text>
      </View>
    );
  }
  const { file } = row;
  const folder = folderName(file.path);
  return (
    <View className="mt-3 border-t border-line-hair px-[18px] pb-2 pt-3">
      <View className="flex-row gap-2.5">
        <Text
          accessibilityRole="header"
          className="min-w-0 flex-1 text-callout font-medium text-fg"
        >
          {fileName(file.path)}
        </Text>
        {(file.kind === "lines" || canShow(file)) && (
          <LineCounts added={file.added} removed={file.removed} />
        )}
      </View>
      {folder !== "" && <Text className="text-label text-fg-muted">{folder}</Text>}
      {file.fact && <Text className="mt-1 text-body text-fg">{file.fact}</Text>}
      {file.kind !== "lines" && (
        <Text className="mt-2 text-body text-fg-muted">{noLinesText(file)}</Text>
      )}
      {canShow(file) && (
        <CardSmallButton disabled={file.reading} onPress={() => onShowFile(file.path)}>
          {file.reading ? "Reading\u2026" : file.kind === "failed" ? "Try again" : "Show it"}
        </CardSmallButton>
      )}
    </View>
  );
}
