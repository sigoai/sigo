import { isInlineAttachmentType, workspaceAttachmentPath } from "@sigo/collab/schema";
import type { TaskDeliveryFile } from "@sigo/tasks/contract";
import { Play } from "lucide-react";
import { useState } from "react";

import { Spinner } from "../../ui/index.ts";
import { useNear } from "../../ui/lib/use-near.ts";
import { CommentFile, FileViewer } from "../comments/comment-attachment-list.tsx";
import { formatFileSize } from "../comments/comment-attachments.ts";
import { useShownFile } from "../comments/use-shown-file.ts";

const TILE_CLASS =
  "group/tile block w-full min-w-0 cursor-pointer border-0 bg-transparent p-0 text-left text-label leading-4 text-fg-muted outline-none disabled:cursor-default";
const TILE_FACE_CLASS =
  "relative grid h-23 place-items-center overflow-hidden rounded-row bg-surface-pane-dim after:absolute after:inset-0 after:rounded-row after:ring-1 after:ring-line-hair after:ring-inset group-focus-visible/tile:ring-2 group-focus-visible/tile:ring-line-focus";
const VIEWER_CLASS = "block max-h-[80vh] w-full rounded-row object-contain";

const isRecording = ({ contentType }: TaskDeliveryFile) => contentType.startsWith("video/");
const isShown = (file: TaskDeliveryFile) =>
  isInlineAttachmentType(file.contentType) || isRecording(file);

/** The files that an agent gave with its report. Pictures and recordings open in the page, others are saved. */
export function TaskResultFiles({
  workspaceId,
  files,
}: {
  readonly workspaceId: string;
  readonly files: readonly TaskDeliveryFile[];
}) {
  if (files.length === 0) return null;
  const shown = files.filter(isShown);
  const others = files.filter((file) => !isShown(file));
  const urlOf = ({ id }: TaskDeliveryFile) => workspaceAttachmentPath(workspaceId, id);
  return (
    <div role="group" aria-label="Files" className="mt-2 flex flex-col gap-2.5">
      {shown.length > 0 && (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(10rem,1fr))] gap-2.5">
          {shown.map((file) =>
            isRecording(file) ? (
              <RecordingTile key={file.id} file={file} url={urlOf(file)} />
            ) : (
              <PictureTile key={file.id} file={file} url={urlOf(file)} />
            ),
          )}
        </div>
      )}
      {others.map((file) => (
        <CommentFile
          key={file.id}
          name={file.name}
          url={urlOf(file)}
          size={formatFileSize(file.size)}
        />
      ))}
    </div>
  );
}

interface TileProps {
  readonly file: TaskDeliveryFile;
  readonly url: string;
}

function PictureTile({ file: { name, size }, url }: TileProps) {
  const [tile, near] = useNear<HTMLButtonElement>();
  const { src, failed, fail } = useShownFile(url, near);
  const [open, setOpen] = useState(false);
  if (failed) return <CommentFile name={name} url={url} size={formatFileSize(size)} />;
  return (
    <>
      <button
        ref={tile}
        type="button"
        data-slot="result-file"
        aria-label={`Open ${name}`}
        aria-busy={!src}
        disabled={!src}
        onClick={() => setOpen(true)}
        className={TILE_CLASS}
      >
        <span className={TILE_FACE_CLASS}>
          {src && (
            <img
              src={src}
              alt=""
              onError={fail}
              className="absolute inset-0 block size-full object-cover object-top"
            />
          )}
        </span>
        <span className="mt-1.5 block truncate">{name}</span>
      </button>
      <FileViewer name={name} open={open} onOpenChange={setOpen}>
        {src && <img src={src} alt={name} className={VIEWER_CLASS} />}
      </FileViewer>
    </>
  );
}

/** A recording can be large, so it is read when somebody opens it. */
function RecordingTile({ file: { name, size, contentType }, url }: TileProps) {
  const [open, setOpen] = useState(false);
  const [wasOpen, setWasOpen] = useState(false);
  // The Service names no type that could run in the page. A `video` element only plays.
  const { src, failed, fail } = useShownFile(
    url,
    wasOpen,
    (blob) => new Blob([blob], { type: contentType }),
  );
  if (failed) return <CommentFile name={name} url={url} size={formatFileSize(size)} />;
  return (
    <>
      <button
        type="button"
        data-slot="result-file"
        aria-label={`Play ${name}`}
        onClick={() => {
          setWasOpen(true);
          setOpen(true);
        }}
        className={TILE_CLASS}
      >
        <span className={TILE_FACE_CLASS}>
          <span className="grid size-8 place-items-center rounded-capsule bg-surface-popover text-fg shadow-rest">
            <Play aria-hidden="true" className="ml-0.5 size-3 fill-current" strokeWidth={0} />
          </span>
        </span>
        <span className="mt-1.5 flex gap-2">
          <span className="min-w-0 flex-1 truncate">{name}</span>
          <span className="flex-none text-fg-subtle tabular-nums">{formatFileSize(size)}</span>
        </span>
      </button>
      <FileViewer name={name} open={open} onOpenChange={setOpen}>
        {src ? (
          <video src={src} controls autoPlay onError={fail} className={VIEWER_CLASS} />
        ) : (
          <div role="status" className="grid h-60 place-items-center text-fg-muted">
            <Spinner className="size-5" />
            <span className="sr-only">Loading the recording</span>
          </div>
        )}
      </FileViewer>
    </>
  );
}
