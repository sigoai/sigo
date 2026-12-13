// macOS display detection and input-source switching for same-machine terminal comparison runs.
import { z } from "zod";

import { sh } from "./process.ts";

const displayPlacementSchema = z.object({
  name: z.string(),
  refreshHz: z.number(),
  x: z.number(),
  y: z.number(),
  width: z.number(),
  height: z.number(),
});

export type DisplayPlacement = z.infer<typeof displayPlacementSchema>;

export function currentInputSource(): string {
  return sh("swift", [
    "-e",
    `import Carbon
let s = TISCopyCurrentKeyboardInputSource().takeRetainedValue()
let id = Unmanaged<CFString>.fromOpaque(TISGetInputSourceProperty(s, kTISPropertyInputSourceID)).takeUnretainedValue() as String
print(id)`,
  ]);
}

export function selectInputSource(targetId: string): void {
  sh("swift", [
    "-e",
    `import Carbon
let target = CommandLine.arguments[1]
let list = TISCreateInputSourceList(nil, false).takeRetainedValue() as! [TISInputSource]
for s in list {
  guard let raw = TISGetInputSourceProperty(s, kTISPropertyInputSourceID) else { continue }
  let id = Unmanaged<CFString>.fromOpaque(raw).takeUnretainedValue() as String
  if id == target {
    TISSelectInputSource(s)
    break
  }
}`,
    targetId,
  ]);
}

export function detectDisplays(): { hz120: DisplayPlacement; hz60: DisplayPlacement } {
  const swift = `
import AppKit
import CoreGraphics
import Foundation
var list: [[String: Any]] = []
for s in NSScreen.screens {
  guard let num = s.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber else { continue }
  let id = CGDirectDisplayID(num.uint32Value)
  let b = CGDisplayBounds(id)
  list.append([
    "name": s.localizedName,
    "refreshHz": s.maximumFramesPerSecond,
    "x": Int(b.origin.x),
    "y": Int(b.origin.y),
    "width": Int(b.size.width),
    "height": Int(b.size.height),
  ])
}
let data = try! JSONSerialization.data(withJSONObject: list)
print(String(data: data, encoding: .utf8)!)
`;
  const raw = sh("swift", ["-e", swift]);
  const parsed = z.array(displayPlacementSchema).safeParse(JSON.parse(raw) as unknown);
  if (!parsed.success) throw new Error(`显示器列表输出格式异常：${raw}`);
  const displays = parsed.data;
  const hz120 = displays.find((d) => d.refreshHz >= 115);
  const hz60 = displays.find((d) => d.refreshHz >= 55 && d.refreshHz <= 65);
  if (!hz120 || !hz60) {
    throw new Error(`需要同时连接 120Hz 与 60Hz 显示器，当前检测到：${JSON.stringify(displays)}`);
  }
  return { hz120, hz60 };
}

export function centerOrigin(d: DisplayPlacement, w = 1200, h = 800): { x: number; y: number } {
  return {
    x: d.x + Math.max(0, Math.floor((d.width - w) / 2)),
    y: d.y + Math.max(28, Math.floor((d.height - h) / 2)),
  };
}
