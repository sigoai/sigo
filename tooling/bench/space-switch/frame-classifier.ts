import { decodePng } from "../../tests/png-pixels.ts";

type Box = { x: number; y: number; width: number; height: number };
export type SceneRegions = Record<string, Box>;

/** Title text only compares pixels that actually changed between the two generations. Mark as a bad frame when neither template matches. */
export function classifyWorkbench(
  old: Buffer,
  target: Buffer,
  regions: SceneRegions,
  hover: readonly number[],
) {
  const a = decodePng(old);
  const b = decodePng(target);
  const markers = Object.entries(regions).map(([name, box]) => {
    const colors = (image: ReturnType<typeof decodePng>) => {
      const counts = new Map<string, number>();
      for (let y = Math.ceil(box.y); y < box.y + box.height; y++)
        for (let x = Math.ceil(box.x); x < box.x + box.width; x++) {
          const pixel = image.at(x, y);
          if (Math.max(...pixel) - Math.min(...pixel) > 45) {
            const color = pixel.join(",");
            counts.set(color, (counts.get(color) ?? 0) + 1);
          }
        }
      return counts;
    };
    if (name.includes("色标")) {
      const strongest = (img: ReturnType<typeof decodePng>) =>
        [...colors(img)].sort((x, y) => y[1] - x[1])[0]?.[0];
      const oldColor = strongest(a),
        targetColor = strongest(b);
      if (!oldColor || !targetColor) throw new Error("探针色标缺失：" + name);
      const oldRgb = channels(oldColor);
      const targetRgb = channels(targetColor);
      // Frozen and live canvases go through different compositing paths; captures only showed a 1-unit per-channel difference.
      const tolerance = 1;
      if (distance(oldRgb, targetRgb) <= 2 * tolerance)
        throw new Error("探针色标的容差重叠：" + name);
      return {
        name,
        classify: (img: ReturnType<typeof decodePng>) => {
          let oldCount = 0;
          let targetCount = 0;
          for (const [color, count] of colors(img)) {
            const rgb = channels(color);
            if (distance(rgb, oldRgb) <= tolerance) oldCount += count;
            if (distance(rgb, targetRgb) <= tolerance) targetCount += count;
          }
          return oldCount >= 8 && !targetCount
            ? "旧"
            : targetCount >= 8 && !oldCount
              ? "目标"
              : "缺失";
        },
      };
    }
    const points: { x: number; y: number; diff: number }[] = [];
    for (let y = Math.ceil(box.y); y < Math.floor(box.y + box.height); y++)
      for (let x = Math.ceil(box.x); x < Math.floor(box.x + box.width); x++) {
        const diff = distance(a.at(x, y), b.at(x, y));
        if (diff > (name.includes("背景") ? 4 : 20)) points.push({ x, y, diff });
      }
    if (points.length < 4) throw new Error(`无法区分两代画面：${name}`);
    return { name, points };
  });
  return (png: Buffer) => {
    const frame = decodePng(png);
    return Object.fromEntries(
      markers.map(({ name, points, classify }) => {
        if (classify) return [name, classify(frame)];
        let oldError = 0;
        let targetError = 0;
        let total = 0;
        let hoverError = 0;
        for (const { x, y, diff } of points) {
          const value = frame.at(x, y);
          oldError += distance(value, a.at(x, y));
          targetError += distance(value, b.at(x, y));
          total += diff;
          hoverError += distance(value, hover);
        }
        return [
          name,
          oldError / total < 0.4 || (name === "目标侧栏背景" && hoverError / points.length < 1)
            ? "旧"
            : targetError / total < 0.4
              ? "目标"
              : "缺失",
        ];
      }),
    );
  };
}

const channels = (color: string) => color.split(",").map(Number);

function distance(a: readonly number[], b: readonly number[]) {
  return Math.max(...a.map((v, i) => Math.abs(v - b[i]!)));
}
