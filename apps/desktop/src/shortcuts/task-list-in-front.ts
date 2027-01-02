import type { WebSurfaceSnapshot } from "sigo-native";

/** Whether the page in front has a Task list, which `Find in view` looks in (decision 0281). */
export function taskListInFront(webSurface: WebSurfaceSnapshot | undefined): boolean {
  return webSurface?.presentation.kind === "page" && webSurface.findInView;
}
