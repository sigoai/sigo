/**
 * Browser CSV download primitive. Serialization is handled by the caller; this only saves content to a local file.
 */

/**
 * Triggers a browser file download; call only in browser contexts (e.g., button onClick).
 *
 * Two requirements cannot be skipped: (1) the anchor must be attached to the document, because Firefox
 * ignores programmatic `click()` on detached nodes; (2) `revokeObjectURL` must wait, because
 * revoking early silently cancels the download in Firefox and Safari, and Desktop starts to read the file only after
 * another process has named it.
 */
export function downloadCsv(content: string, fileName: string): void {
  downloadFile(content, fileName, "text/csv;charset=utf-8");
}

const REVOKE_AFTER_MS = 60_000;

export function downloadFile(content: BlobPart, fileName: string, type: string): void {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  anchor.style.display = "none";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), REVOKE_AFTER_MS);
}
