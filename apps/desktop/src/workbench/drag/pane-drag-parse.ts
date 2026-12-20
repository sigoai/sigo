// Runtime guards for `SigoLayout.resolveDropZone` JSON payloads (no `as` casts on bridge data).
import { isJsonRecord } from "../../platform/json-record.ts";
import type {
  MovePaneZoneName,
  PaneDropTarget,
  ResolvedDropZone,
  StageRect,
} from "./pane-drag-model.ts";

function isStageRect(value: unknown): value is StageRect {
  return (
    isJsonRecord(value) &&
    typeof value["x"] === "number" &&
    typeof value["y"] === "number" &&
    typeof value["width"] === "number" &&
    typeof value["height"] === "number"
  );
}

function isMovePaneZoneName(value: unknown): value is MovePaneZoneName {
  return (
    value === "center" ||
    value === "left" ||
    value === "right" ||
    value === "top" ||
    value === "bottom"
  );
}

function parsePaneDropTarget(value: unknown): PaneDropTarget | null {
  if (!isJsonRecord(value)) return null;
  const kind = value["kind"];
  if (kind === "tabBarEmpty") return { kind: "tabBarEmpty" };
  if (kind === "tab" && typeof value["tabId"] === "string") {
    return { kind: "tab", tabId: value["tabId"] };
  }
  if (kind === "outer") {
    const zone = value["zone"];
    if (zone === "left" || zone === "right" || zone === "top" || zone === "bottom") {
      return { kind: "outer", zone };
    }
    return null;
  }
  if (kind === "pane" && typeof value["paneId"] === "string" && isMovePaneZoneName(value["zone"])) {
    return { kind: "pane", paneId: value["paneId"], zone: value["zone"] };
  }
  return null;
}

/** Narrows a `SigoLayout.resolveDropZone` JSON payload into a `ResolvedDropZone`. */
export function parseResolvedDropZone(raw: string): ResolvedDropZone | null {
  const parsed: unknown = JSON.parse(raw);
  if (!isJsonRecord(parsed)) return null;
  const target = parsePaneDropTarget(parsed["target"]);
  const highlightRect = parsed["highlightRect"];
  if (!target || !isStageRect(highlightRect)) return null;
  return {
    target,
    highlightRect,
    isSwap: parsed["isSwap"] === true,
    isOuter: parsed["isOuter"] === true,
  };
}
