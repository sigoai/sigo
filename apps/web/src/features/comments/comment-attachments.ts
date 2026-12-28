import { readAttachmentPath } from "@sigo/collab/schema";

import { withoutHiddenCharacters } from "../../ui/code/reply-links.ts";

// The files of a comment are the last lines of its Markdown, one link or image each. So a draft, a refused text, and an
// edit carry them without a second place to keep them, the Service counts them where it reads the text, and the CLI
// shows them (ADR-0112). The field takes them off the end and shows them as rows.

export interface CommentAttachment {
  readonly name: string;
  /** Its path at the Service. */
  readonly url: string;
  readonly isImage: boolean;
  /** For people, such as `2.4 MB`. An image has none. */
  readonly size: string | undefined;
}

const LINE = /^(!?)\[((?:[^[\]\\]|\\.)*)\]\(([^\s()]+)(?: "([\d.]+ (?:B|KB|MB))")?\)$/;

function readLine(line: string): CommentAttachment | undefined {
  const [, image, name = "", address = "", size] = LINE.exec(line) ?? [];
  const url = readAttachmentPath(address);
  if (!url) return undefined;
  // A name must not turn itself around to look like another type of file.
  const shown = withoutHiddenCharacters(name.replace(/\\(.)/g, "$1"));
  return { name: shown || "file", url, isImage: image === "!", size };
}

function writeLine({ name, url, isImage, size }: CommentAttachment): string {
  const label = name.replace(/\s+/g, " ").replace(/[\\[\]*_`<>~&!]/g, "\\$&");
  return `${isImage ? "!" : ""}[${label}](${url}${size ? ` "${size}"` : ""})`;
}

/** Takes the files off the end of a comment. `joinCommentAttachments` puts them back the same way. */
export function splitCommentAttachments(markdown: string): {
  readonly text: string;
  readonly attachments: readonly CommentAttachment[];
} {
  const attachments: CommentAttachment[] = [];
  let text = markdown;
  while (text.endsWith(")")) {
    const start = text.lastIndexOf("\n") + 1;
    const attachment = readLine(text.slice(start));
    if (!attachment) break;
    attachments.unshift(attachment);
    text = text.slice(0, start).replace(/\n{1,2}$/, "");
  }
  return { text, attachments };
}

export function joinCommentAttachments(
  text: string,
  attachments: readonly CommentAttachment[],
): string {
  return [...(text ? [text] : []), ...attachments.map(writeLine)].join("\n\n");
}

/** `2.4 MB`, counted like the limit of 25 MB. */
export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${String(bytes)} B`;
  const kilobytes = Math.round(bytes / 1024);
  if (kilobytes < 1024) return `${String(kilobytes)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1).replace(/\.0$/, "")} MB`;
}
