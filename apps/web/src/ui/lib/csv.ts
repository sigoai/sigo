/**
 * Browser CSV download primitive. Serialization is handled by the caller; this only saves content to a local file.
 */

/**
 * Triggers a browser file download; call only in browser contexts (e.g., button onClick).
 *
 * Two requirements cannot be skipped: (1) the anchor must be attached to the document, because Firefox
 * ignores programmatic `click()` on detached nodes; (2) `revokeObjectURL` must be deferred to the next task,
 * because revoking within the same task silently cancels pending downloads in Firefox/Safari.
 */
export function downloadCsv(content: string, fileName: string): void {
  downloadFile(content, fileName, "text/csv;charset=utf-8");
}

export function downloadFile(content: string, fileName: string, type: string): void {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  anchor.style.display = "none";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
