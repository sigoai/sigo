// File classification, bounded streaming, and local file reads (ADR-0038, SIGO-421).
export { classifyFileBytes, countTextLines, type FileClassification } from "./file-kind.ts";
export { readLocalFile } from "./file-local-reader.ts";
