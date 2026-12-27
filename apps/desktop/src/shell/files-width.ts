import { signal, Storage } from "nsh";

import { FILES_WIDTH } from "./narrow-window.ts";

const STORAGE_KEY = "sigo.files-width";

const width = signal(FILES_WIDTH);

void Storage.getItem(STORAGE_KEY)
  .then((raw) => {
    const stored = Number(raw);
    if (stored > 0) width.set(stored);
  })
  .catch(() => {
    // It starts as wide as ever when nothing readable is stored.
  });

/** How wide the person made the Files card. The window may leave it less. */
export function filesWidth(): number {
  return width();
}

export function setFilesWidth(next: number): void {
  width.set(next);
  void Storage.setItem(STORAGE_KEY, String(next)).catch(() => {
    // This run still keeps the width.
  });
}
