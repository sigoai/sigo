import { X } from "lucide-react";
import { useState } from "react";

import { Dialog, DialogContent, DialogTitle } from "./dialog.tsx";
import { useFileSource } from "./lib/use-blob-source.ts";
import { cn } from "./lib/utils.ts";
import type { ComposerImage } from "./use-composer-images.ts";

/** An image that is still in the field, read from its file. */
function FileImage({
  file,
  alt,
  className,
}: {
  readonly file: File;
  readonly alt: string;
  readonly className: string;
}) {
  const image = useFileSource(file);
  return <img ref={image} alt={alt} draggable={false} className={className} />;
}

/** Thumbnails above the draft, dimmed while they upload; a click shows one in full, and each has a button to remove it. */
function ComposerImages({
  images,
  onRemove,
}: {
  images: readonly ComposerImage[];
  onRemove: (id: string) => void;
}) {
  const [previewId, setPreviewId] = useState<string>();
  const previewIndex = images.findIndex((image) => image.id === previewId);
  const preview = images[previewIndex];
  if (images.length === 0) return null;
  return (
    <>
      <div
        role="group"
        aria-label={`${images.length} ${images.length === 1 ? "image" : "images"} attached`}
        className="flex flex-wrap gap-2 px-1 pt-1"
      >
        {images.map((image, index) => {
          const name = `Pasted image ${index + 1}`;
          const uploading = image.state === "uploading";
          return (
            <div key={image.id} className="relative size-14 flex-none">
              <FileImage
                file={image.picked}
                alt={uploading ? `${name}, uploading` : name}
                className={cn(
                  "block size-full rounded-row bg-surface-ground object-cover shadow-[inset_0_0_0_0.5px_var(--line-hair)]",
                  uploading && "opacity-40",
                )}
              />
              {/* A sibling over the image, not a wrapper, so the image keeps its own accessible name. */}
              <button
                type="button"
                aria-label={`Preview image ${index + 1}`}
                onClick={() => setPreviewId(image.id)}
                className="absolute inset-0 cursor-zoom-in rounded-row border-0 bg-transparent p-0 focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none"
              />
              <button
                type="button"
                aria-label={`Remove image ${index + 1}`}
                onClick={() => onRemove(image.id)}
                className="absolute -top-1.5 -right-1.5 grid size-5 cursor-pointer place-items-center rounded-capsule border-0 bg-surface-popover p-0 text-fg-muted shadow-rest ring-[0.5px] ring-line-hair hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none"
              >
                <X aria-hidden="true" className="size-2.5" strokeWidth={2.4} />
              </button>
            </div>
          );
        })}
      </div>
      <Dialog
        open={preview !== undefined}
        onOpenChange={(open) => !open && setPreviewId(undefined)}
      >
        <DialogContent size="xl" aria-describedby={undefined} className="p-3">
          <DialogTitle className="sr-only">{`Pasted image ${previewIndex + 1}`}</DialogTitle>
          {preview && (
            <FileImage
              file={preview.picked}
              alt={`Pasted image ${previewIndex + 1}, full size`}
              className="block max-h-[80vh] w-full rounded-row object-contain"
            />
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

export { ComposerImages, FileImage };
