/** Home navigation accepts only internal tab paths; system URLs are handled by the app shell's QR scan, push, and terminal deep-link flows. */
export function redirectSystemPath({
  path,
  initial,
}: {
  path: string;
  initial: boolean;
}): string | null {
  return initial && (path === "/" || path === "/bots" || path === "/computers") ? path : null;
}
