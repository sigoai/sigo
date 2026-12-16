import type { AnyExtension } from "@tiptap/core";
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from "@tiptap/react";
import { ImageOff } from "lucide-react";
import { useEffect, useState, type RefObject } from "react";

import {
  extractWorkspaceAttachmentPath,
  fetchWorkspaceAttachmentObjectUrl,
} from "./task-attachments.ts";

// Authenticated Workspace image rendering and non-blocking upload placeholder card matching
// DeskTaskDetail (`uploading` state, Decision 0124, SIGO-655).

export interface PendingAttachmentUpload {
  readonly id: string;
  readonly filename: string;
  readonly percent: number;
}

export function TaskAttachmentUploadCard({ upload }: { readonly upload: PendingAttachmentUpload }) {
  const clamped = Math.min(100, Math.max(0, Math.round(upload.percent)));
  return (
    <figure
      aria-label={`${upload.filename}, uploading, ${String(clamped)} percent`}
      aria-busy="true"
      data-slot="task-attachment-uploading"
      className="m-0 mt-1 flex w-90 max-w-full flex-col gap-2 rounded-card bg-fill-faint p-2.5 ring-1 ring-line-hair ring-inset"
    >
      <span aria-hidden="true" className="block h-37.5 rounded-inner bg-fill-regular opacity-70" />
      <figcaption className="flex flex-col gap-1.5">
        <span className="flex items-center gap-2 text-label leading-4">
          <span className="min-w-0 flex-1 truncate text-fg">{upload.filename}</span>
          <span className="flex-none text-fg-subtle tabular-nums">
            Uploading {String(clamped)}%
          </span>
        </span>
        <span
          aria-hidden="true"
          className="block h-0.75 overflow-hidden rounded-capsule bg-fill-regular"
        >
          <span
            className="block h-full rounded-capsule bg-accent transition-[width]"
            style={{ width: `${String(clamped)}%` }}
          />
        </span>
      </figcaption>
    </figure>
  );
}

export interface TaskAttachmentImageProps {
  readonly src: string;
  readonly alt?: string | undefined;
  readonly title?: string | undefined;
  readonly serviceOrigin: string;
  readonly getToken: (() => Promise<string>) | undefined;
}

export function TaskAttachmentImage({
  src,
  alt,
  title,
  serviceOrigin,
  getToken,
}: TaskAttachmentImageProps) {
  const attachmentPath = extractWorkspaceAttachmentPath(src, serviceOrigin);
  const [resolved, setResolved] = useState<{
    readonly key: string;
    readonly objectUrl: string | null;
    readonly failed: boolean;
  } | null>(null);

  useEffect(() => {
    if (!attachmentPath || !serviceOrigin || !getToken) return;
    const controller = new AbortController();
    let revokeUrl: (() => void) | null = null;
    const key = `${serviceOrigin}${attachmentPath}`;

    void fetchWorkspaceAttachmentObjectUrl({
      serviceOrigin,
      attachmentPath,
      getToken,
      signal: controller.signal,
    })
      .then((result) => {
        if (controller.signal.aborted) {
          result.revoke();
          return;
        }
        revokeUrl = result.revoke;
        setResolved({ key, objectUrl: result.objectUrl, failed: false });
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setResolved({ key, objectUrl: null, failed: true });
        }
      });

    return () => {
      controller.abort();
      revokeUrl?.();
    };
  }, [attachmentPath, getToken, serviceOrigin]);

  if (!attachmentPath) {
    return (
      <img
        src={src}
        alt={alt ?? ""}
        {...(title ? { title } : {})}
        className="my-1 block max-h-100 w-auto max-w-full self-start rounded-card ring-1 ring-line-hair"
      />
    );
  }

  const key = `${serviceOrigin}${attachmentPath}`;
  const state = resolved?.key === key ? resolved : null;

  if (state?.failed) {
    return (
      <figure
        data-slot="task-attachment-error"
        className="m-0 my-1 inline-flex items-center gap-2 rounded-card bg-fill-faint px-3 py-2 text-label text-fg-subtle ring-1 ring-line-hair ring-inset"
      >
        <ImageOff aria-hidden="true" className="size-4 flex-none" />
        <span>{alt || "Image unavailable"}</span>
      </figure>
    );
  }

  if (!state?.objectUrl) {
    return (
      <figure
        aria-label={`Loading ${alt || "image"}`}
        aria-busy="true"
        data-slot="task-attachment-loading"
        className="m-0 my-1 flex w-90 max-w-full flex-col gap-2 rounded-card bg-fill-faint p-2.5 ring-1 ring-line-hair ring-inset"
      >
        <span
          aria-hidden="true"
          className="block h-37.5 rounded-inner bg-fill-regular opacity-70"
        />
        {alt && <figcaption className="truncate text-label text-fg-subtle">{alt}</figcaption>}
      </figure>
    );
  }

  return (
    <img
      src={state.objectUrl}
      alt={alt ?? ""}
      {...(title ? { title } : {})}
      data-slot="task-attachment-image"
      data-attachment-path={attachmentPath}
      className="my-1 block max-h-100 w-auto max-w-full self-start rounded-card ring-1 ring-line-hair"
    />
  );
}

function createCollabImageNodeView(options: {
  readonly serviceOrigin: string;
  readonly getToken: (() => Promise<string>) | undefined;
}) {
  return function CollabImageNodeView(props: NodeViewProps) {
    const rawSrc = props.node.attrs["src"];
    const rawAlt = props.node.attrs["alt"];
    const rawTitle = props.node.attrs["title"];
    const src = typeof rawSrc === "string" ? rawSrc : "";
    const alt = typeof rawAlt === "string" ? rawAlt : undefined;
    const title = typeof rawTitle === "string" ? rawTitle : undefined;

    return (
      <NodeViewWrapper as="div" className="my-1">
        <TaskAttachmentImage
          src={src}
          alt={alt}
          title={title}
          serviceOrigin={options.serviceOrigin}
          getToken={options.getToken}
        />
      </NodeViewWrapper>
    );
  };
}

/**
 * Replaces the base `"image"` extension from `createCollabExtensions()` with a NodeView-backed
 * extension that fetches Workspace attachments using the active Account credential.
 */
export function withAuthenticatedCollabImages(
  extensions: readonly AnyExtension[],
  options: {
    readonly serviceOrigin: string;
    readonly getToken: (() => Promise<string>) | undefined;
  },
): AnyExtension[] {
  const NodeViewComponent = createCollabImageNodeView(options);
  return extensions.map((ext) => {
    if (ext.name !== "image") return ext;

    // Extend the shared Image node without changing its schema name or markdown serialization.
    const extensible = ext as AnyExtension & {
      extend: (config: Record<string, unknown>) => AnyExtension;
    };
    return extensible.extend({
      addNodeView() {
        return ReactNodeViewRenderer(NodeViewComponent);
      },
    });
  });
}

export function TaskAttachmentInput({
  inputRef,
  onSelect,
}: {
  readonly inputRef: RefObject<HTMLInputElement | null>;
  readonly onSelect: (files: readonly File[]) => void;
}) {
  return (
    <input
      ref={inputRef}
      type="file"
      accept="image/png,image/jpeg,image/gif,image/webp,image/avif"
      aria-hidden="true"
      tabIndex={-1}
      className="hidden"
      onChange={(event) => {
        const files = event.target.files ? Array.from(event.target.files) : [];
        event.target.value = "";
        if (files.length > 0) onSelect(files);
      }}
    />
  );
}
