import { downloadFile } from "./download-file.ts";

/** Saves CSV text as a file. The caller serializes it. */
export function downloadCsv(content: string, fileName: string): void {
  downloadFile(content, fileName, "text/csv;charset=utf-8");
}
