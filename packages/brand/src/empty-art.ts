import { type MarkDot, nebulaColor } from "./mark.ts";

/**
 * Picture of an empty page: the halftone of the mark with what the page is for in the place of the S.
 * Geometry and colors follow `docs/design/EmptyArt.dc.html` (decision 0185), in the same 24 x 24 canvas.
 */
export type EmptyArtShape =
  | "mark"
  | "terminal"
  | "computer"
  | "power"
  | "folder"
  | "tasks"
  | "page";

/** A dot with the color it has on a dark or a light page. */
export type EmptyArtDot = MarkDot & { fill: string; opacity: number };

type Line = readonly (readonly [number, number])[];

const CENTER = 12;

function arc(cy: number, from: number, sweep: number, radius = 3.9): Line {
  return Array.from({ length: 41 }, (_, i) => {
    const a = ((from + (sweep * i) / 40) * Math.PI) / 180;
    return [CENTER + radius * Math.cos(a), cy + radius * Math.sin(a)];
  });
}

/** The spiral arms beside the S, one on each side. */
const ARMS: readonly Line[] = [1, -1].map((side) =>
  Array.from({ length: 41 }, (_, i) => {
    const a = ((-45 + (115 * i) / 40) * Math.PI) / 180;
    const rho = side * (5.5 + (3.4 * i) / 40);
    return [CENTER + rho * Math.cos(a), CENTER + rho * Math.sin(a)];
  }),
);

// prettier-ignore
const LINES: Readonly<Record<EmptyArtShape, readonly Line[]>> = {
  mark: [arc(8.1, 0, -270), arc(15.9, -90, 270)],
  terminal: [[[6.6, 7.4], [11.2, 12], [6.6, 16.6]], [[13, 16.6], [18, 16.6]]],
  computer: [[[6.4, 7], [17.6, 7], [17.6, 14], [6.4, 14], [6.4, 7]], [[4.4, 17.2], [19.6, 17.2]]],
  power: [arc(12.8, -50, 280, 5.6), [[12, 5], [12, 11.4]]],
  folder: [[[5, 7.4], [9.6, 7.4], [11.4, 9.2], [19, 9.2], [19, 16.8], [5, 16.8], [5, 7.4]]],
  tasks: [[[6.4, 12.4], [10.4, 16.4], [17.8, 8]]],
  page: [
    [[7.4, 5.8], [16.6, 5.8], [16.6, 18.2], [7.4, 18.2], [7.4, 5.8]],
    [[10.2, 10.4], [13.8, 10.4]],
    [[10.2, 13.6], [13.8, 13.6]],
  ],
};

const clamp = (value: number) => Math.max(0, Math.min(1, value));
const smoothstep = (t: number) => clamp(t) ** 2 * (3 - 2 * clamp(t));
const round = (value: number) => Number(value.toFixed(2));

function distance(lines: readonly Line[], x: number, y: number): number {
  let min = Infinity;
  for (const line of lines) {
    for (const [i, [bx, by]] of line.entries()) {
      const [ax, ay] = line[i - 1] ?? [bx, by];
      const length = (bx - ax) ** 2 + (by - ay) ** 2;
      const t = length && clamp(((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / length);
      min = Math.min(min, Math.hypot(x - ax - t * (bx - ax), y - ay - t * (by - ay)));
    }
  }
  return min;
}

/** The dots of a picture. The ground of `mark` runs on past the canvas and is gone below it, where the title is. */
export function emptyArtDots(shape: EmptyArtShape, background: "dark" | "light"): EmptyArtDot[] {
  const isMark = shape === "mark";
  // The mark keeps its 13 x 13 dots; a finer shape needs 17 x 17 to be read.
  const step = 20 / (isMark ? 12 : 16);
  const reach = isMark ? 2.975 : 2.1;
  const edge = isMark ? 27 : 10.5;
  const half = Math.ceil(edge / step);
  const dots: EmptyArtDot[] = [];
  for (let i = -half; i <= half; i++) {
    for (let j = -half; j <= half; j++) {
      const x = CENTER + i * step;
      const y = CENTER + j * step;
      const away = Math.hypot(x - CENTER, y - CENTER);
      if (away > edge) continue;
      const arms = isMark ? 0.12 * clamp(1 - distance(ARMS, x, y) / 2.4) ** 1.555 : 0;
      const k = Math.max(clamp(1 - distance(LINES[shape], x, y) / reach) ** 1.555, arms);
      const ease = smoothstep((edge - away) / (isMark ? 20 : 3.2));
      const size = Math.min(step * (0.087 + 0.4 * k) * (ease + (1 - ease) * k * 0.6), edge - away);
      const r = isMark ? size * clamp((25 - y) / 4) : size;
      if (r <= 0.04) continue;
      const fill = nebulaColor({ x, y, k }, background);
      dots.push({ x: round(x), y: round(y), r: round(r), fill, opacity: k > 0.02 ? 1 : 0.6 });
    }
  }
  return dots;
}

/** The picture as an SVG image, for clients that draw it from a file. */
export function emptyArtSvg(shape: EmptyArtShape, background: "dark" | "light"): string {
  const [size, viewBox] = shape === "mark" ? [480, "-15 -15 54 54"] : [184, "0 0 24 24"];
  const circles = emptyArtDots(shape, background).map(
    ({ x, y, r, fill, opacity }) =>
      `<circle cx="${x}" cy="${y}" r="${r}" fill="${fill}"${opacity < 1 ? ` fill-opacity="${opacity}"` : ""}/>`,
  );
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="${viewBox}">${circles.join("")}</svg>\n`;
}
