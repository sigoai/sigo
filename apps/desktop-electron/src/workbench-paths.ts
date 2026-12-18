// Path routing for the desktop workbench protocol (`sigo-local://workbench/`, ADR-0011): `/api/` is
// the only non-page prefix; all other GETs go to static asset serving. Pure function, unit-tested.

/**
 * Whether the path falls under the reserved `/api/` prefix: checked via the first non-empty decoded
 * segment so `/%61pi/...` and `//api/...` still match and never receive the SPA shell as a page path.
 * A path whose first segment fails to decode is not an API route and is rejected by static serving.
 */
export function isApiPath(pathname: string) {
  const first = pathname.split("/").find(Boolean) ?? "";
  try {
    return decodeURIComponent(first).toLowerCase() === "api";
  } catch {
    return false;
  }
}
