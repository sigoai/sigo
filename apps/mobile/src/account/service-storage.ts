/**
 * Key prefix (`<prefix>_cookie`) used by expoClient to store session cookies. The official Service keeps
 * `sigo`, while other Services store separately by origin so switching Services never mixes or overwrites sessions.
 */
export function sessionStoragePrefix(service: URL, official: URL | undefined): string {
  if (official?.origin === service.origin) return "sigo";
  const port = service.port ? `_${service.port}` : "";
  return `sigo_${service.protocol.replace(":", "")}_${service.hostname}${port}`.replace(
    /[^A-Za-z0-9._-]/g,
    "_",
  );
}
