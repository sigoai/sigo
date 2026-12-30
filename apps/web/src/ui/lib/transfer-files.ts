/**
 * The files that are pasted or dropped. A folder comes as a file whose bytes cannot be read, so it is left out and said
 * by itself. The transfer answers only while its event is handled.
 */
export function transferFiles(data: DataTransfer): {
  readonly files: readonly File[];
  readonly folder: boolean;
} {
  const folders = new Set(
    // A test or an older engine has no items.
    Array.from(data.items ?? []).flatMap((item) => {
      const entry = item.kind === "file" ? item.webkitGetAsEntry() : null;
      return entry?.isDirectory ? [entry.name] : [];
    }),
  );
  return {
    files: [...data.files].filter(({ name }) => !folders.has(name)),
    folder: folders.size > 0,
  };
}
