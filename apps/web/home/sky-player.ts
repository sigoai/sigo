import { GATHERED, createSky, skyAt } from "./sky.ts";

const FONT = '13px "JetBrains Mono"';

function paint(canvas: HTMLCanvasElement, sky: ReturnType<typeof createSky>, time: number) {
  const { clientWidth: width, clientHeight: height } = canvas;
  const context = canvas.getContext("2d");
  if (!context || !width || !height) return;
  const scale = Math.min(2, Math.max(1, devicePixelRatio));
  const pixels = { width: Math.round(width * scale), height: Math.round(height * scale) };
  if (canvas.width !== pixels.width || canvas.height !== pixels.height)
    Object.assign(canvas, pixels);
  const style = getComputedStyle(canvas);
  const token = (name: string) => style.getPropertyValue(name).trim();
  const ink = style.color;
  const { layers, calls, words } = skyAt(sky, time, width, height);
  const disc = (x: number, y: number, radius: number) => {
    context.moveTo(x + radius, y);
    context.arc(x, y, radius, 0, 2 * Math.PI);
  };

  context.setTransform(scale, 0, 0, scale, 0, 0);
  context.clearRect(0, 0, width, height);
  context.fillStyle = ink;
  for (const [layer, discs] of layers.entries()) {
    context.globalAlpha = (layer + 1) / 5;
    context.beginPath();
    for (let i = 0; i < discs.length; i += 3)
      disc(discs[i] ?? 0, discs[i + 1] ?? 0, discs[i + 2] ?? 0);
    context.fill();
  }

  context.font = FONT;
  context.textBaseline = "middle";
  context.textAlign = "left";
  context.lineJoin = "round";
  for (const call of calls) {
    const color = call.waiting ? token("--status-attention") : ink;
    context.strokeStyle = color;
    context.lineWidth = 1;
    for (const ring of call.rings) {
      context.globalAlpha = ring.alpha;
      context.beginPath();
      disc(call.x, call.y, ring.radius);
      context.stroke();
    }
    context.globalAlpha = call.alpha;
    context.fillStyle = color;
    context.beginPath();
    disc(call.x, call.y, call.radius);
    context.fill();
    // The ground around the words is cleared, so they stay readable among the stars.
    const text = call.waiting ? "Needs you" : "Working";
    context.globalAlpha = call.wordsAlpha;
    context.lineWidth = 10;
    context.strokeStyle = token("--surface-canvas");
    context.strokeText(text, call.x + 17, call.y + 0.5);
    context.fillStyle = call.waiting ? ink : token("--fg-muted");
    context.fillText(text, call.x + 17, call.y + 0.5);
  }
  context.globalAlpha = words.alpha;
  context.fillStyle = ink;
  context.textAlign = "center";
  context.fillText("Nothing needs you", words.x, words.y);
}

/** Plays the star field for as long as the page is open. The button pauses it; reduced motion starts it at rest. */
export function playSky(canvas: HTMLCanvasElement, button: HTMLButtonElement) {
  const sky = createSky();
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  let clock = 0;
  let playing = false;
  let seen = true;
  let frame = 0;
  let last = 0;
  const draw = () => paint(canvas, sky, clock);
  const tick = (now: number) => {
    // A tab that comes back continues where it was, instead of jumping ahead.
    clock += Math.min(0.1, (now - last) / 1000);
    last = now;
    draw();
    frame = requestAnimationFrame(tick);
  };
  const update = () => {
    cancelAnimationFrame(frame);
    button.setAttribute("aria-label", playing ? "Pause animation" : "Play animation");
    button.toggleAttribute("data-playing", playing);
    if (playing && seen) {
      last = performance.now();
      frame = requestAnimationFrame(tick);
    } else draw();
  };
  const follow = () => {
    playing = !reduced.matches;
    if (reduced.matches) clock = GATHERED;
    update();
  };

  button.hidden = false;
  button.addEventListener("click", () => {
    playing = !playing;
    update();
  });
  reduced.addEventListener("change", follow);
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", draw);
  new ResizeObserver(draw).observe(canvas);
  new IntersectionObserver((entries) => {
    seen = entries.at(-1)?.isIntersecting ?? true;
    update();
  }).observe(canvas);
  void document.fonts.load(FONT, "Needs you").then(draw, draw);
  follow();
}
