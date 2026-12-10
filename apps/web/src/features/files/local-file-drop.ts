export function containsFilePathControlCharacter(path: string): boolean {
  return /\p{Cc}/u.test(path);
}

// Decision 0106: insert original absolute paths as POSIX shell arguments.
export function formatLocalFileDrop(paths: readonly string[]): string | undefined {
  if (paths.length === 0) return undefined;
  const argumentsToInsert: string[] = [];
  for (const path of paths) {
    if (!/^(?:\/|[a-zA-Z]:[\\/]|\\\\)/u.test(path) || containsFilePathControlCharacter(path))
      return undefined;
    argumentsToInsert.push(
      /^[a-zA-Z0-9/._+=:@%~,-]+$/u.test(path) ? path : `'${path.replaceAll("'", "'\\''")}'`,
    );
  }
  return `${argumentsToInsert.join(" ")} `;
}
