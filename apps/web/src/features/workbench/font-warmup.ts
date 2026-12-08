// CJK font face warmup (SIGO-290): UI fonts (Inter, system font) lack CJK glyphs, so CJK falls back to system fonts by weight and size.
// The first time a combination appears, the browser performs font fallback and shaping synchronously in that layout -- when first clicking an agent in Inbox,
// the "Needs you" bar and "Cmd+J Next" added tens of milliseconds of forced layout inside the click handler. Lay out the used combinations offscreen once when idle after startup so fallback fonts and shaping caches are ready.
// Only warms up fonts without changing background tab layout semantics.

/** UI font sizes and weights (Tailwind classes matching component tokens). */
const SIZES = ["text-caption", "text-label", "text-body"] as const;
const WEIGHTS = ["font-normal", "font-medium", "font-semibold"] as const;
/** Body text inherits the page font; `font-sans` is the system font stack used by components such as Kbd. */
const FAMILIES = ["", "font-sans"] as const;

/** Agent footer and common UI copy (covering common characters is enough; fallback fonts load once per combination). */
export const WARMUP_TEXT =
  "等你回复 · 刚刚 分钟 还有个在等你 下一个 终端 标签 空间 收件箱 输入 接管 本机 电脑";

/** Max wait for idle: run after this timeout even if continuously busy. */
const IDLE_TIMEOUT_MS = 2000;

let started = false;

/** Call once after page startup: lay out offscreen once during idle time after fonts are ready, then remove. */
export function startFontWarmup(): void {
  if (started || typeof document === "undefined") return;
  started = true;
  const fonts = document.fonts?.ready ?? Promise.resolve();
  void fonts.then(() => whenIdle(warmFonts));
}

function whenIdle(run: () => void) {
  if (typeof requestIdleCallback === "function") {
    requestIdleCallback(run, { timeout: IDLE_TIMEOUT_MS });
    return;
  }
  // WebKit lacks requestIdleCallback: fall back to a macrotask.
  setTimeout(run, 0);
}

/** Append, lay out, and remove in the same task: invisible on the page and not queryable. */
export function warmFonts(): void {
  const host = document.createElement("div");
  host.setAttribute("aria-hidden", "true");
  host.style.cssText =
    "position:fixed;left:-10000px;top:0;visibility:hidden;pointer-events:none;white-space:nowrap";
  for (const family of FAMILIES)
    for (const size of SIZES)
      for (const weight of WEIGHTS) {
        const span = document.createElement("span");
        span.className = [family, size, weight].filter(Boolean).join(" ");
        span.textContent = WARMUP_TEXT;
        host.append(span);
      }
  document.body.append(host);
  host.getBoundingClientRect();
  host.remove();
}
