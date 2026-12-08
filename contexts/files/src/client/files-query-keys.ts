// React-free TanStack Query key helpers for memory-only Files caching and watch invalidation (ADR-0039, SIGO-421).

export const FILES_QUERY_NAMESPACE = "files" as const;

export function filesReadAllKey(): readonly ["files", "read"] {
  return [FILES_QUERY_NAMESPACE, "read"] as const;
}

export function filesReadRootPrefixKey(
  environmentId: string,
  rootHandle: string,
): readonly ["files", "read", string, string] {
  return [FILES_QUERY_NAMESPACE, "read", environmentId, rootHandle] as const;
}

export function filesReadFilePrefixKey(
  environmentId: string,
  rootHandle: string,
  path: string,
): readonly ["files", "read", string, string, string] {
  return [FILES_QUERY_NAMESPACE, "read", environmentId, rootHandle, path] as const;
}

export function filesReadQueryKey(
  environmentId: string,
  rootHandle: string,
  path: string,
  revision: number,
): readonly ["files", "read", string, string, string, number] {
  return [FILES_QUERY_NAMESPACE, "read", environmentId, rootHandle, path, revision] as const;
}

export function filesReadPreviewQueryKey(
  environmentId: string,
  rootHandle: string,
  path: string,
  revision: number,
): readonly ["files", "read-preview", string, string, string, number] {
  return [
    FILES_QUERY_NAMESPACE,
    "read-preview",
    environmentId,
    rootHandle,
    path,
    revision,
  ] as const;
}

export function filesDiffAllKey(): readonly ["files", "diff"] {
  return [FILES_QUERY_NAMESPACE, "diff"] as const;
}

export function filesDiffRootPrefixKey(
  environmentId: string,
  rootHandle: string,
): readonly ["files", "diff", string, string] {
  return [FILES_QUERY_NAMESPACE, "diff", environmentId, rootHandle] as const;
}

export function filesDiffFilePrefixKey(
  environmentId: string,
  rootHandle: string,
  path: string,
): readonly ["files", "diff", string, string, string] {
  return [FILES_QUERY_NAMESPACE, "diff", environmentId, rootHandle, path] as const;
}

export function filesDiffQueryKey(
  environmentId: string,
  rootHandle: string,
  path: string,
  revision: number,
): readonly ["files", "diff", string, string, string, number] {
  return [FILES_QUERY_NAMESPACE, "diff", environmentId, rootHandle, path, revision] as const;
}
