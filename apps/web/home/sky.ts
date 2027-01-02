// The star field of the official home page (decision 0274), as a pure function of time.
// The page paints it (sky-player.ts), and the build draws its finished mark for a page without JavaScript (build.ts).

/** One loop, in seconds. */
const LOOP = 21;
/** When each star calls. */
const CALLS = [1.2, 4.8, 8.4] as const;
/** How long a star waits for its answer. */
const ANSWER = 1.7;
/** When the finished mark drifts apart. */
const LEAVE = 17;
/** The moment the finished mark rests, for reduced motion and for the still. */
export const GATHERED = 15;
/** Where each star calls, from the middle of the mark, in mark widths. */
const SPOTS = [
  [-0.1, -0.12],
  [0.04, 0.2],
  [0.33, -0.33],
] as const;
/** The small version of the Sigo mark: x, y and radius of each dot, 24 by 24 (decision 0042). */
const MARK: readonly (readonly [number, number, number])[] = [
  [8.1, 5.25, 1.05],
  [10.7, 5.25, 1.05],
  [13.3, 5.25, 1.05],
  [15.9, 5.25, 1.05],
  [6.8, 7.5, 1.05],
  [9.4, 7.5, 1.05],
  [14.6, 7.5, 1.05],
  [17.2, 7.5, 1.05],
  [8.1, 9.75, 1.05],
  [9.4, 12.0, 1.05],
  [12.0, 12.0, 1.05],
  [14.6, 12.0, 1.05],
  [15.9, 14.25, 1.05],
  [6.8, 16.5, 1.05],
  [9.4, 16.5, 1.05],
  [14.6, 16.5, 1.05],
  [17.2, 16.5, 1.05],
  [8.1, 18.75, 1.05],
  [10.7, 18.75, 1.05],
  [13.3, 18.75, 1.05],
  [15.9, 18.75, 1.05],
  [22.5, 12.0, 0.75],
  [21.99, 15.24, 0.75],
  [20.49, 18.17, 0.75],
  [18.17, 20.49, 0.75],
  [15.24, 21.99, 0.75],
  [12.0, 22.5, 0.75],
  [8.76, 21.99, 0.75],
  [5.83, 20.49, 0.75],
  [3.51, 18.17, 0.75],
  [2.01, 15.24, 0.75],
  [1.5, 12.0, 0.75],
  [2.01, 8.76, 0.75],
  [3.51, 5.83, 0.75],
  [5.83, 3.51, 0.75],
  [8.76, 2.01, 0.75],
  [12.0, 1.5, 0.75],
  [15.24, 2.01, 0.75],
  [18.17, 3.51, 0.75],
  [20.49, 5.83, 0.75],
  [21.99, 8.76, 0.75],
];

type Star = { along: number; across: number; phase: number; radius: number; alpha: number };
type Grain = Star & { x: number; y: number; group: 0 | 1 | 2; late: number; bend: number };
export type Sky = { grains: Grain[]; dust: Star[] };

export type Call = {
  x: number;
  y: number;
  waiting: boolean;
  radius: number;
  alpha: number;
  wordsAlpha: number;
  rings: { radius: number; alpha: number }[];
};
export type SkyMoment = {
  /** Discs as x, y, radius triples. Layer `i` has the opacity `(i + 1) / 5`. */
  layers: number[][];
  calls: Call[];
  words: { x: number; y: number; alpha: number };
};

const clamp = (value: number) => Math.max(0, Math.min(1, value));
const ease = (value: number) => {
  const t = clamp(value);
  return t < 0.5 ? 4 * t ** 3 : 1 - (2 - 2 * t) ** 3 / 2;
};

/** Every star comes from a fixed seed, so each visit has the same sky. */
export function createSky(): Sky {
  let seed = 11;
  const random = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  const gauss = () => (random() + random() + random() + random() - 2) * 1.2;
  const knots = Array.from({ length: 7 }, () => ({
    at: random(),
    width: 0.06 + random() * 0.1,
  }));
  const star = (): Star & { bright: boolean } => {
    const knot = knots[Math.floor(random() * knots.length)];
    const along = knot && random() < 0.55 ? clamp(knot.at + gauss() * knot.width) : random();
    const across = gauss() * (random() < 0.2 ? 0.26 : 0.1);
    const phase = random() * 2 * Math.PI;
    const bright = random() < 0.05;
    return {
      along,
      across,
      phase,
      bright,
      radius: bright ? 1.5 + random() * 0.9 : 0.45 + random() * 0.5,
      alpha: bright ? 1 : 0.35 + random() * 0.5,
    };
  };
  const grains = MARK.flatMap(([x, y, r]) => {
    const ring = r < 1;
    const count = ring ? 44 : 86;
    const group = ring ? 2 : y < 12 || (y === 12 && x < 11) ? 0 : 1;
    // The S is written from top to bottom; the ring closes clockwise from the top.
    const turn = (Math.atan2(x - 12, 12 - y) / (2 * Math.PI) + 1) % 1;
    const order = ring ? turn : (y - (group === 1 ? 12 : 5)) / 7;
    return Array.from({ length: count }, (_, index): Grain => {
      const reach = Math.sqrt((index + 0.5) / count) * r * 0.97;
      const angle = index * 2.39996 + x;
      return {
        ...star(),
        x: (x + Math.cos(angle) * reach - 12) / 24,
        y: (y + Math.sin(angle) * reach - 12) / 24,
        group,
        late: order * 0.7 + random() * 0.25,
        bend: 0.1 + random() * 0.22,
      };
    });
  });
  const dust = Array.from({ length: 700 }, () => {
    const { bright, ...rest } = star();
    return {
      ...rest,
      across: rest.across * 1.25,
      radius: bright ? 1.3 : rest.radius * 0.85,
      alpha: 0.3 + random() * 0.5,
    };
  });
  return { grains, dust };
}

function callAt(since: number, x: number, y: number, size: number): Call | undefined {
  const back = since - ANSWER;
  if (since < 0 || back > 1.5) return undefined;
  const rise = 1 - (1 - clamp(since / 0.45)) ** 3;
  const gone = ease((back - 0.5) / 0.9);
  const spread = 1 - (1 - clamp(back / 1.5)) ** 2;
  const rings =
    back >= 0
      ? [{ radius: 6 + spread * size * 0.5, alpha: 0.35 * (1 - spread) }]
      : [0, 0.5]
          .filter((shift) => since * 0.8 > shift)
          .map((shift) => (since * 0.8 + shift) % 1)
          .map((part) => ({ radius: 5 + part * 22, alpha: 0.55 * (1 - part) }));
  return {
    x,
    y,
    rings,
    waiting: back < 0,
    radius: 5 * rise * (1 - gone * 0.7),
    alpha: 1 - gone,
    wordsAlpha: rise * (1 - gone),
  };
}

/** What the sky looks like `time` seconds after it began, in a box of `width` by `height` px. */
export function skyAt(sky: Sky, time: number, width: number, height: number): SkyMoment {
  const size = Math.max(60, Math.min(width * 0.72, height * 0.68, 680));
  const midX = width / 2;
  const midY = (height - 44) / 2;
  const now = time % LOOP;
  const edge = Math.min(50, height * 0.07);
  const layers: number[][] = [[], [], [], [], []];
  const put = (x: number, y: number, radius: number, alpha: number) => {
    if (radius > 0.05 && alpha > 0.04)
      layers[Math.min(4, Math.floor(alpha * 5))]?.push(x, y, radius);
  };
  const rest = (star: Star, along: number): [number, number] => [
    (0.98 - 0.72 * along + star.across + Math.sin(time * 0.3 + star.phase) * 0.008) * width,
    (0.04 + 0.92 * along + star.across * 0.55 + Math.cos(time * 0.24 + star.phase * 2) * 0.008) *
      height,
  ];
  // Nothing crosses the edge of the box, where the menu and the words are.
  const inside = (x: number, y: number) => clamp(y / 16) * clamp((height - y) / 16) * clamp(x / 40);
  // Stars at rest thin out around the part of the mark that is already there.
  const formed =
    ((ease((now - 4) / 2) + ease((now - 7.6) / 2)) / 2) * (1 - ease((now - LEAVE) / 2));
  const room = (x: number, y: number) =>
    clamp(y / edge) *
    clamp((height - y) / edge) *
    (1 - 0.8 * formed * clamp((size * 0.5 - Math.hypot(x - midX, y - midY)) / (size * 0.14)));

  const gathered = ease((now - 10) / 3) * (1 - ease((now - LEAVE) / 3));
  for (const star of sky.dust) {
    const along = (star.along + time * 0.006 * (1 + Math.abs(Math.sin(star.phase)))) % 1;
    const [x, y] = rest(star, along);
    const ends = Math.min(1, Math.sin(along * Math.PI) * 4);
    put(x, y, star.radius, star.alpha * inside(x, y) * room(x, y) * ends * (1 - 0.75 * gathered));
  }

  const spots = SPOTS.map(([x, y]) => [midX + x * size, midY + y * size] as const);
  const settled = Math.max(0.55, (size / 486) * 1.35);
  const shine = ((now - 13.4) / 2.4) * 1.8 - 0.9;
  for (const grain of sky.grains) {
    const [fromX, fromY] = rest(grain, grain.along + Math.sin(time * 0.12 + grain.phase) * 0.03);
    const [spotX, spotY] = spots[grain.group] ?? [midX, midY];
    // The answer spreads out from the star that called, and a grain leaves when it arrives.
    const wave = Math.min(1, Math.hypot(fromX - spotX, fromY - spotY) / (size * 1.2)) * 0.7;
    const slant = (grain.x + grain.y) * 0.7;
    const part =
      now < LEAVE
        ? ease((now - (CALLS[grain.group] ?? 0) - ANSWER - wave - grain.late) / 1.9)
        : 1 - ease((now - LEAVE - (slant + 0.5) * 0.9 - grain.late * 0.2) / 2.3);
    const dx = midX + grain.x * size - fromX;
    const dy = midY + grain.y * size - fromY;
    const air = Math.sin(part * Math.PI);
    const x =
      fromX + dx * part - dy * grain.bend * air + Math.sin(fromY * 0.02 + time * 0.9) * air * 14;
    const y =
      fromY + dy * part + dx * grain.bend * air + Math.cos(fromX * 0.02 + time * 0.9) * air * 14;
    const glint = 1 + 0.42 * Math.exp(-(((slant - shine) / 0.1) ** 2)) * part;
    put(
      x,
      y,
      (grain.radius + (settled - grain.radius) * part) * glint,
      (grain.alpha * room(fromX, fromY) * (1 - part) + part) * inside(x, y),
    );
  }

  const calls = spots.flatMap(([x, y], index) => {
    const call = callAt(now - (CALLS[index] ?? 0), x, y, size);
    return call ? [call] : [];
  });
  const words = {
    x: midX,
    y: midY + size / 2 + 20 + Math.min(16, height * 0.02),
    alpha: clamp((now - 13.6) / 0.6) * (1 - clamp((now - LEAVE) / 0.4)),
  };
  return { layers, calls, words };
}

/** The finished mark as an SVG, for a page without JavaScript. The page uses it as a mask, so it takes the color of the theme. */
export function gatheredSvg(width: number, height: number) {
  const { layers } = skyAt(createSky(), GATHERED, width, height);
  const paths = layers.map((discs, layer) => {
    let d = "";
    for (let i = 0; i < discs.length; i += 3) {
      const [x = 0, y = 0, r = 0] = discs.slice(i, i + 3);
      const arc = `a${r.toFixed(2)} ${r.toFixed(2)} 0 1 0 `;
      d += `M${(x - r).toFixed(1)} ${y.toFixed(1)}${arc}${(2 * r).toFixed(2)} 0${arc}${(-2 * r).toFixed(2)} 0`;
    }
    return `<path fill-opacity="${(layer + 1) / 5}" d="${d}"/>`;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}">${paths.join("")}</svg>\n`;
}
