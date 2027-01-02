import { isInlineAttachmentType, workspaceAttachmentPath } from "@sigo/collab/schema";
import type { TaskDeliveryFile } from "@sigo/tasks/contract";
import { Play } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { Spinner } from "../../ui/index.ts";
import { useNear } from "../../ui/lib/use-near.ts";
import { CommentFile } from "../comments/comment-attachment-list.tsx";
import { formatFileSize } from "../comments/comment-attachments.ts";
import { useShownFile } from "../comments/use-shown-file.ts";
import { TaskResultViewer } from "./task-result-viewer.tsx";

const TILE_CLASS =
  "group/tile block w-full min-w-0 cursor-pointer border-0 bg-transparent p-0 text-left text-label leading-4 text-fg-muted outline-none disabled:cursor-default";
const TILE_FACE_CLASS =
  "relative grid h-37 place-items-center overflow-hidden rounded-row bg-surface-pane-dim after:absolute after:inset-0 after:rounded-row after:ring-1 after:ring-line-hair after:ring-inset group-focus-visible/tile:ring-2 group-focus-visible/tile:ring-line-focus";
const SHOWN_CLASS = "block max-h-full max-w-full rounded-card object-contain shadow-modal";

const isRecording = ({ contentType }: TaskDeliveryFile) => contentType.startsWith("video/");
const isShown = (file: TaskDeliveryFile) =>
  isInlineAttachmentType(file.contentType) || isRecording(file);

/** The files that an agent gave with its report. Pictures and recordings open over the window, others are saved. */
export function TaskResultFiles({
  workspaceId,
  files,
}: {
  readonly workspaceId: string;
  readonly files: readonly TaskDeliveryFile[];
}) {
  const [openIndex, setOpenIndex] = useState<number>();
  const [stage, setStage] = useState<HTMLElement | null>(null);
  const pressed = useRef<HTMLElement>(null);
  if (files.length === 0) return null;
  const shown = files.filter(isShown);
  const others = files.filter((file) => !isShown(file));
  const urlOf = ({ id }: TaskDeliveryFile) => workspaceAttachmentPath(workspaceId, id);
  return (
    <div role="group" aria-label="Files" className="mt-4 flex flex-col gap-2.5">
      {shown.length > 0 && (
        <div className="grid grid-cols-3 gap-2.5">
          {shown.map((file, index) => {
            const Tile = isRecording(file) ? RecordingTile : PictureTile;
            return (
              <Tile
                key={file.id}
                file={file}
                url={urlOf(file)}
                isOpen={index === openIndex}
                stage={index === openIndex ? stage : null}
                onOpen={(tile) => {
                  pressed.current = tile;
                  setOpenIndex(index);
                }}
              />
            );
          })}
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
      <TaskResultViewer
        name={openIndex === undefined ? undefined : shown[openIndex]?.name}
        position={(openIndex ?? 0) + 1}
        total={shown.length}
        onStage={setStage}
        onStep={(by) => setOpenIndex((before = 0) => (before + by + shown.length) % shown.length)}
        onClose={() => setOpenIndex(undefined)}
        // WebKit gives no focus to a button that is pressed, so the page has to remember it.
        onClosed={() => pressed.current?.focus({ preventScroll: true })}
      />
    </div>
  );
}

interface TileProps {
  readonly file: TaskDeliveryFile;
  readonly url: string;
  readonly isOpen: boolean;
  /** Where this one is shown large, while it is. */
  readonly stage: HTMLElement | null;
  readonly onOpen: (tile: HTMLElement) => void;
}

/** What cannot be shown is a file to save, also in the viewer. */
function FailedFile({ file: { name, size }, url, stage }: TileProps) {
  const row = <CommentFile name={name} url={url} size={formatFileSize(size)} />;
  return (
    <>
      {row}
      {stage &&
        createPortal(
          <div className="flex flex-col items-center gap-3 rounded-card bg-surface-popover p-6 text-body text-fg shadow-modal">
            <p className="m-0">This file cannot be shown here.</p>
            {row}
          </div>,
          stage,
        )}
    </>
  );
}

function Loading({ children }: { readonly children: ReactNode }) {
  return (
    <div role="status" className="grid place-items-center text-fg">
      <Spinner className="size-5" />
      <span className="sr-only">{children}</span>
    </div>
  );
}

function PictureTile(props: TileProps) {
  const {
    file: { name },
    url,
    isOpen,
    stage,
    onOpen,
  } = props;
  const [tile, near] = useNear<HTMLButtonElement>();
  const { src, failed, fail } = useShownFile(url, near || isOpen);
  if (failed) return <FailedFile {...props} />;
  return (
    <>
      <button
        ref={tile}
        type="button"
        data-slot="result-file"
        aria-label={`Open ${name}`}
        aria-busy={!src}
        disabled={!src}
        onClick={({ currentTarget }) => onOpen(currentTarget)}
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
      {stage &&
        createPortal(
          src ? (
            <img src={src} alt={name} className={SHOWN_CLASS} />
          ) : (
            <Loading>Loading the picture</Loading>
          ),
          stage,
        )}
    </>
  );
}

/** A recording can be large, so it is read when somebody opens it. */
function RecordingTile(props: TileProps) {
  const {
    file: { name, size, contentType },
    url,
    isOpen,
    stage,
    onOpen,
  } = props;
  const [wasOpen, setWasOpen] = useState(false);
  if (isOpen && !wasOpen) setWasOpen(true);
  // The Service names no type that could run in the page. A `video` element only plays.
  const { src, failed, fail } = useShownFile(
    url,
    wasOpen,
    (blob) => new Blob([blob], { type: contentType }),
  );
  if (failed) return <FailedFile {...props} />;
  return (
    <>
      <button
        type="button"
        data-slot="result-file"
        aria-label={`Play ${name}`}
        onClick={({ currentTarget }) => onOpen(currentTarget)}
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
      {stage &&
        createPortal(
          src ? (
            <video src={src} controls autoPlay onError={fail} className={SHOWN_CLASS} />
          ) : (
            <Loading>Loading the recording</Loading>
          ),
          stage,
        )}
    </>
  );
}
