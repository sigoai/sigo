import type { WebSurfaceSnapshot } from "sigo-native";

/** What the stage shows. Under a Web dialog that is what was open before it (decision 0197). */
export function stageKind(
  surface: WebSurfaceSnapshot | undefined,
): WebSurfaceSnapshot["presentation"]["kind"] {
  if (!surface) return "workbench";
  if (surface.dialog) return surface.behindRoute ? "page" : "workbench";
  return surface.presentation.kind;
}

/** The page on the stage, or empty when it shows none. */
export function stageRoute(surface: WebSurfaceSnapshot | undefined): string {
  if (!surface || stageKind(surface) !== "page") return "";
  return surface.dialog ? surface.behindRoute : surface.activeRoute;
}

/** The page in front. A card covers what is on the stage, so the card alone is in front. */
export function pageInFront(surface: WebSurfaceSnapshot | undefined): {
  readonly card: boolean;
  readonly page: string;
} {
  return surface?.dialog
    ? { card: true, page: surface.activeRoute }
    : { card: false, page: stageRoute(surface) };
}
