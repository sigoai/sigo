export function buildRelayOAuthRedirectUri(relayOrigin: string, returnTo: string): string {
  const base = relayOrigin.endsWith("/") ? relayOrigin.slice(0, -1) : relayOrigin;
  return `${base}/oauth/callback?return_to=${encodeURIComponent(returnTo)}`;
}

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function extractReadingItems(data: unknown): readonly Record<string, unknown>[] {
  if (Array.isArray(data)) {
    return data.filter((item): item is Record<string, unknown> => isPlainRecord(item));
  }
  if (isPlainRecord(data)) {
    for (const key of ["check_runs", "channels", "messages", "nodes", "issues"]) {
      const candidate = data[key];
      if (Array.isArray(candidate)) {
        return candidate.filter((item): item is Record<string, unknown> => isPlainRecord(item));
      }
    }
    const nested = data["data"];
    if (isPlainRecord(nested)) {
      return extractReadingItems(nested);
    }
  }
  return [];
}
