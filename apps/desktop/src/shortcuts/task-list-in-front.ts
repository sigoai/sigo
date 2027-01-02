import { parsePageAddress } from "@sigo/commands";
import type { WebSurfaceSnapshot } from "sigo-native";

/** Whether the page in front has a Task list, which `Find in view` looks in (decision 0279). */
export function taskListInFront(webSurface: WebSurfaceSnapshot | undefined): boolean {
  if (webSurface?.presentation.kind !== "page") return false;
  const { kind } = parsePageAddress(webSurface.activeRoute);
  return kind === "workspace" || kind === "tasks" || kind === "project";
}
