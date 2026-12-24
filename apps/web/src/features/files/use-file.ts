import { isMarkdownPath, splitCodeLines, summarizeDiffHunks } from "@sigo/code-view";
import type { FilesFileDiffReply, FilesFileReadReply } from "@sigo/files/client";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import type { FileReference } from "../peek/peek-slot.tsx";
import type { EnvironmentFiles } from "./environment-files.ts";
import { splitPath } from "./file-paths.ts";
import {
  failureCode,
  fileDiffQuery,
  fileReadQuery,
  fileRootQuery,
  useLiveRoot,
} from "./file-queries.ts";

export type FileView = "preview" | "file" | "changes";

export interface FilePlace {
  /** The handle of the folder that the computer reads from. */
  readonly root: string;
  /** The folder's path on the computer. */
  readonly folder: string;
  /** The file's path in it. */
  readonly path: string;
}

/** What there is to show of a file. */
export type FileContent =
  | { readonly kind: "loading" }
  | { readonly kind: "failed"; readonly error: Error; readonly retry: () => void }
  | { readonly kind: "text"; readonly text: string; readonly lines: readonly string[] }
  | { readonly kind: "image"; readonly bytes: Uint8Array; readonly mime: string }
  | { readonly kind: "binary"; readonly size: number }
  | { readonly kind: "changes"; readonly diff: FilesFileDiffReply };

export interface FileState {
  readonly content: FileContent;
  /** The views to choose from; none when there is only one. */
  readonly views: readonly { readonly value: FileView; readonly label: string }[];
  readonly view: FileView;
  readonly changed: { readonly added: number; readonly removed: number } | undefined;
  /** What the strip above the content says. */
  readonly note: string | undefined;
  readonly gone: boolean;
  readonly sensitive: boolean;
  /** Text and images show in a pane; anything else has nothing to show there. */
  readonly pinnable: boolean;
}

const VIEW = {
  preview: { value: "preview", label: "Preview" },
  source: { value: "file", label: "Source" },
  file: { value: "file", label: "File" },
  changes: { value: "changes", label: "Changes" },
} as const;

const NO_VIEWS: FileState["views"] = [];

function viewsOf(path: string, { meta }: FilesFileReadReply, changed: boolean): FileState["views"] {
  if (meta.kind !== "text") return NO_VIEWS;
  if (isMarkdownPath(path)) return [VIEW.preview, VIEW.source, ...(changed ? [VIEW.changes] : [])];
  return changed ? [VIEW.file, VIEW.changes] : NO_VIEWS;
}

function readContent({ meta, bytes }: FilesFileReadReply): FileContent {
  if (meta.kind === "binary") return { kind: "binary", size: meta.size };
  if (meta.kind === "image") return { kind: "image", bytes, mime: meta.mime };
  const text = new TextDecoder().decode(bytes);
  return { kind: "text", text, lines: splitCodeLines(text) };
}

/** The last text of a deleted file, from what its diff removed. */
function removedText({ hunks }: FilesFileDiffReply): string {
  return hunks
    .flatMap(({ lines }) => lines)
    .filter(({ kind }) => kind === "remove")
    .map(({ text }) => text)
    .join("\n");
}

const count = (value: number) => value.toLocaleString("en-US");

/** A file of a folder, read from the computer and read again when it changes there. */
export function useFileContent(
  files: EnvironmentFiles,
  place: FilePlace | undefined,
  offline: boolean,
  chosen: FileView | undefined,
): FileState {
  const { root = "", path = "" } = place ?? {};
  const read = useQuery({ ...fileReadQuery(files, root, path), enabled: place !== undefined });
  const gone = failureCode(read.error) === "not_found";
  const text = read.data?.meta.kind === "text";
  const diff = useQuery({
    ...fileDiffQuery(files, root, path),
    enabled: place !== undefined && (text || gone),
  });
  const differs = diff.data !== undefined && diff.data.hunks.length > 0;
  // Asked for its changes, a file shows nothing else while they are on their way.
  const hasDiff = differs || (chosen === "changes" && diff.isPending);
  const views = read.data && !gone ? viewsOf(path, read.data, hasDiff) : NO_VIEWS;
  const wanted = views.some(({ value }) => value === chosen) ? chosen : undefined;
  const view = wanted ?? views[0]?.value ?? "file";
  const meta = read.data?.meta;

  function content(): FileContent {
    if (view === "changes") {
      if (diff.data) return { kind: "changes", diff: diff.data };
      return diff.error
        ? { kind: "failed", error: diff.error, retry: () => void diff.refetch() }
        : { kind: "loading" };
    }
    if (read.data) return readContent(read.data);
    if (gone && diff.data && diff.data.hunks.length > 0) {
      const text = removedText(diff.data);
      return { kind: "text", text, lines: splitCodeLines(text) };
    }
    if (!read.error || (gone && diff.isFetching)) return { kind: "loading" };
    return { kind: "failed", error: read.error, retry: () => void read.refetch() };
  }

  const shown = content();
  const has = shown.kind !== "failed" && shown.kind !== "loading";
  const { lineCount, totalLineCount } = meta ?? {};
  let note: string | undefined;
  if (gone && has) note = "This file was deleted. This is what was in it.";
  else if (offline && has) note = "This computer is offline. This is the last version read.";
  else if (shown.kind === "text" && meta?.truncated)
    note = totalLineCount
      ? `The first ${count(lineCount ?? shown.lines.length)} of ${count(totalLineCount)} lines`
      : `The first ${count(lineCount ?? shown.lines.length)} lines`;
  return {
    content: shown,
    views,
    view,
    changed: differs && !gone ? summarizeDiffHunks(diff.data.hunks) : undefined,
    note,
    gone,
    sensitive: meta?.sensitive ?? diff.data?.meta.sensitive ?? false,
    pinnable: !gone && has && shown.kind !== "binary",
  };
}

/** A file by its absolute path: finds the folder it is in, and follows both. */
export function useFile(
  files: EnvironmentFiles,
  reference: FileReference,
  first?: FileView,
): FileState & {
  readonly place: FilePlace | undefined;
  readonly onView: (view: FileView) => void;
} {
  const [chosen, setChosen] = useState(first);
  const found = useQuery(fileRootQuery(files, reference));
  const place = found.data && {
    root: found.data.root.handle,
    folder: found.data.root.rootPath ?? splitPath(reference.path).folder,
    path: found.data.relativePath,
  };
  const { offline } = useLiveRoot(files, place?.root, () => void found.refetch());
  const state = useFileContent(files, place, offline, chosen);
  const failed: FileContent | undefined =
    !place && found.error
      ? { kind: "failed", error: found.error, retry: () => void found.refetch() }
      : undefined;
  return { ...state, content: failed ?? state.content, place, onView: setChosen };
}
