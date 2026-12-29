/** The files of this app on a phone, by address. */
export const disk = new Map<string, Uint8Array>();

type Part = string | { readonly uri: string };

const join = (parts: readonly Part[]) =>
  parts.map((part) => (typeof part === "string" ? part : part.uri)).join("/");

class Directory {
  readonly uri: string;
  constructor(...parts: Part[]) {
    this.uri = join(parts);
  }
  get exists() {
    return [...disk.keys()].some((uri) => uri.startsWith(`${this.uri}/`));
  }
  /** What the person chooses. Without one they go back. */
  static chosen: string | undefined;
  static async pickDirectoryAsync() {
    if (Directory.chosen === undefined)
      throw Object.assign(new Error("Cancelled"), { code: "ERR_PICKER_CANCELLED" });
    return new Directory(Directory.chosen);
  }
  createFile(name: string) {
    return new File(this, name);
  }
  create() {
    return undefined;
  }
  delete() {
    for (const uri of disk.keys()) if (uri.startsWith(`${this.uri}/`)) disk.delete(uri);
  }
}

class File {
  readonly uri: string;
  constructor(...parts: Part[]) {
    this.uri = join(parts);
  }
  async bytes() {
    const bytes = disk.get(this.uri);
    if (!bytes) throw new Error(`No file at ${this.uri}`);
    return bytes;
  }
  delete() {
    disk.delete(this.uri);
  }
  writeSync(bytes: Uint8Array) {
    disk.set(this.uri, bytes);
  }
}

/** Stands in for `expo-file-system`, which needs a native module at import time. */
export const expoFileSystemMock = { Directory, File, Paths: { cache: "file:///cache" } };

/** The folder that the person chooses on Android. */
export function chooseFolder(uri: string | undefined): void {
  Directory.chosen = uri;
}
