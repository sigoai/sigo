type FilesKey<T extends readonly unknown[]> = readonly ["environment", string, "files", ...T];

export function filesEnvironmentKey<T extends readonly unknown[]>(
  environmentKey: string,
  ...parts: T
): FilesKey<T> {
  return ["environment", environmentKey, "files", ...parts];
}

export const filesReadAllKey = (environmentKey: string): FilesKey<["read"]> =>
  filesEnvironmentKey(environmentKey, "read" as const);

export const filesReadRootPrefixKey = (
  environmentKey: string,
  root: string,
): FilesKey<["read", string]> => [...filesReadAllKey(environmentKey), root] as const;

export const filesReadFilePrefixKey = (
  environmentKey: string,
  root: string,
  path: string,
): FilesKey<["read", string, string]> =>
  [...filesReadRootPrefixKey(environmentKey, root), path] as const;

export const filesReadQueryKey = (
  environmentKey: string,
  root: string,
  path: string,
  revision: number,
): FilesKey<["read", string, string, number]> =>
  [...filesReadFilePrefixKey(environmentKey, root, path), revision] as const;

export const filesReadPreviewQueryKey = (
  environmentKey: string,
  root: string,
  path: string,
  revision: number,
): FilesKey<["read-preview", string, string, number]> =>
  filesEnvironmentKey(environmentKey, "read-preview" as const, root, path, revision);

export const filesDiffAllKey = (environmentKey: string): FilesKey<["diff"]> =>
  filesEnvironmentKey(environmentKey, "diff" as const);

export const filesDiffRootPrefixKey = (
  environmentKey: string,
  root: string,
): FilesKey<["diff", string]> => [...filesDiffAllKey(environmentKey), root] as const;

export const filesDiffFilePrefixKey = (
  environmentKey: string,
  root: string,
  path: string,
): FilesKey<["diff", string, string]> =>
  [...filesDiffRootPrefixKey(environmentKey, root), path] as const;

export const filesDiffQueryKey = (
  environmentKey: string,
  root: string,
  path: string,
  revision: number,
): FilesKey<["diff", string, string, number]> =>
  [...filesDiffFilePrefixKey(environmentKey, root, path), revision] as const;

export const filesChangesQueryKey = (
  environmentKey: string,
  root: string,
): FilesKey<["changes", string]> => filesEnvironmentKey(environmentKey, "changes" as const, root);

export const filesDirectoryQueryKey = (
  environmentKey: string,
  root: string,
  path: string,
): FilesKey<["directory", string, string]> =>
  filesEnvironmentKey(environmentKey, "directory" as const, root, path);

export const filesSearchRootPrefixKey = (
  environmentKey: string,
  root: string,
): FilesKey<["search", string]> => filesEnvironmentKey(environmentKey, "search" as const, root);

export const filesSearchQueryKey = (
  environmentKey: string,
  root: string,
  query: string,
  limit: number | undefined,
): FilesKey<["search", string, string, number | undefined]> =>
  [...filesSearchRootPrefixKey(environmentKey, root), query, limit] as const;
