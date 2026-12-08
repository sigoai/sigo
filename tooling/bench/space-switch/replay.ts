import { readFileSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { classifyWorkbench } from "./frame-classifier.ts";
import { incompleteCapture, windowFrameSchema } from "./window-capture.ts";

const region = z.object({
  x: z.number().nonnegative(),
  y: z.number().nonnegative(),
  width: z.number().positive(),
  height: z.number().positive(),
});

const [directory, old, target] = process.argv.slice(2);
const filename = /^frame-\d+\.png$/;
if (!directory || !old || !target || !filename.test(old) || !filename.test(target)) {
  throw new Error("用法：replay.ts <采样目录> <旧模板 frame-N.png> <目标模板 frame-N.png>");
}

const png = (name: string) => readFileSync(join(directory, name));
const regions = z
  .record(z.string(), region)
  .parse(JSON.parse(readFileSync(join(directory, "regions.json"), "utf8")));
const classify = classifyWorkbench(png(old), png(target), regions, []);
const envelope = z.object({ version: z.literal(1), type: z.string() });
for (const line of readFileSync(join(directory, "window.ndjson"), "utf8").split("\n")) {
  if (!line) continue;
  const event: unknown = JSON.parse(line);
  if (envelope.parse(event).type !== "frame") continue;
  const frame = windowFrameSchema.parse(event);
  if (!frame.file && !incompleteCapture(frame)) continue;
  console.log(
    JSON.stringify({
      ...frame,
      incomplete: incompleteCapture(frame),
      ...(frame.file && { labels: classify(png(frame.file)) }),
    }),
  );
}
