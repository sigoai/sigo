import type { ReactNode } from "react";

import { CodeLineViewer } from "../../ui/code/code-line-viewer.tsx";
import { FileDiffView } from "../../ui/code/file-diff-view.tsx";
import { copyText } from "../../ui/lib/clipboard.ts";
import { FileImage } from "./file-image.tsx";
import { fileSize, joinPath, splitPath } from "./file-paths.ts";
import { failureCode } from "./file-queries.ts";
import { FileSkeleton, FileStop } from "./file-stop.tsx";
import { MarkdownDocument } from "./markdown-document.tsx";
import type { FilePlace, FileState } from "./use-file.ts";

export const copyPath = (path: string) =>
  void copyText(path, "The path was not copied. Allow the clipboard for this page and try again.");

const REASONS: Readonly<Record<string, string>> = {
  not_found: "It is not on the computer any more.",
  outside_root: "It is outside the folder that Sigo may read here.",
  not_file: "It is a folder, not a file.",
  timeout: "The computer took too long to answer.",
  disconnected: "The computer is not connected.",
  unavailable: "The computer could not read it.",
  terminal_not_found: "Its terminal has ended.",
  remote_machine_unsupported: "Files of this Remote machine cannot be read here.",
};

/** Why the computer did not give a file, a folder or a change. */
export const failureReason = (error: Error): string =>
  REASONS[failureCode(error) ?? ""] ?? "The computer could not read it.";

/** What is in a file, in a peek, a pane or the Changes sheet. */
export function FileBody({
  state,
  place,
  line,
  path,
  onOpenFile,
}: {
  readonly state: FileState;
  readonly place: FilePlace | undefined;
  readonly line?: number | undefined;
  /** The absolute path. */
  readonly path: string;
  /** A link in the file names another file, by its absolute path. */
  readonly onOpenFile: (path: string) => void;
}): ReactNode {
  const { content, view, sensitive } = state;
  switch (content.kind) {
    case "loading":
      return <FileSkeleton label="Reading file from the computer" />;
    case "failed":
      return (
        <FileStop
          title="Could not open this file"
          text={failureReason(content.error)}
          action={{ label: "Try again", run: content.retry }}
        />
      );
    case "binary":
      return (
        <FileStop
          title="This file has no preview"
          text={`It is not text or an image. ${fileSize(content.size)}`}
          action={{ label: "Copy path", run: () => copyPath(path) }}
        />
      );
    case "image":
      return <FileImage bytes={content.bytes} mime={content.mime} name={splitPath(path).name} />;
    case "changes":
      return <FileDiffView path={path} diff={content.diff} ariaLabel="What changed" />;
    case "text":
      return view === "preview" && place ? (
        <MarkdownDocument
          path={place.path}
          text={content.text}
          onOpenFile={(relative) => onOpenFile(joinPath(place.folder, relative))}
        />
      ) : (
        <CodeLineViewer
          path={path}
          text={content.text}
          lines={content.lines}
          sensitive={sensitive}
          targetLine={line}
        />
      );
  }
}

/** What the reader must know about the content: that it is old, or not all of it. */
export function FileNote({ note }: { readonly note: string | undefined }) {
  return note ? (
    <p role="status" className="m-0 flex-none px-3.5 pb-2 text-body text-fg-muted">
      {note}
    </p>
  ) : null;
}
