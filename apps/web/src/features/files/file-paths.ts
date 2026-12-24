// Paths of files on a computer, which can be of another system than this browser's.

const isWindowsPath = (path: string) => /^(?:[a-z]:[\\/]|\\\\)/i.test(path);

/** The absolute path of a file in a folder; `relative` always has forward slashes. */
export function joinPath(folder: string, relative: string): string {
  const separator = isWindowsPath(folder) ? "\\" : "/";
  const base = folder.replace(/[\\/]+$/, "");
  return `${base}${separator}${relative.replaceAll("/", separator)}`;
}

export function splitPath(path: string): { readonly name: string; readonly folder: string } {
  const at = Math.max(path.lastIndexOf("/"), isWindowsPath(path) ? path.lastIndexOf("\\") : -1);
  return { name: path.slice(at + 1), folder: path.slice(0, Math.max(at, 0)) };
}

// oxlint-disable-next-line no-control-regex -- A path with these characters would press keys in the terminal.
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

/** The path as one word of a shell; undefined for one that a terminal would not take as text. */
export function shellWord(path: string): string | undefined {
  if (path === "" || CONTROL.test(path)) return undefined;
  if (/^[\w@%+=:,./-]+$/.test(path)) return path;
  return isWindowsPath(path) ? `"${path}"` : `'${path.replaceAll("'", `'\\''`)}'`;
}

export function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
