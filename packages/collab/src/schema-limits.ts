/** Maximum Yjs document state size per collaborative rich-text body (512 KB, ADR-0060). */
export const COLLAB_MAX_STATE_BYTES: number = 512 * 1024;

/** Approaching-limit warning threshold (~78% of 512 KB = 400 KB, SIGO-798). */
export const COLLAB_SIZE_WARNING_THRESHOLD_BYTES: number = 400 * 1024;

/** Maximum size in bytes of one Workspace attachment, of any type (25 MB, ADR-0112). */
export const COLLAB_ATTACHMENT_MAX_BYTES: number = 25 * 1024 * 1024;

/** The raster images that are shown in the page. Everything else, SVG too, is only ever a download. */
export const INLINE_ATTACHMENT_TYPES: readonly [
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/avif",
] = ["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif"];
