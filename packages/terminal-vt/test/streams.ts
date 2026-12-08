// Deterministic VT streams for tests. The flood stream matches the generator (same seed and structure) in the terminal host's differ-perf.test.ts
// for direct comparison between performance thresholds and host baselines.
const WORDS = [
  "const",
  "value",
  "终端",
  "render",
  "=>",
  "await",
  "输入法",
  "frame",
  "42",
  "{}",
  "diff",
  "错误：",
  "src/host.rs:118",
  "✓",
  "warning",
];

/** Deterministic PRNG (mulberry32). */
export function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function color(next: () => number): string {
  const pick = next();
  if (pick < 0.4) return `\x1b[${30 + Math.floor(next() * 8)}m`;
  if (pick < 0.65) return `\x1b[38;5;${Math.floor(next() * 256)}m`;
  if (pick < 0.85) {
    const [r, g, b] = [next(), next(), next()].map((value) => Math.floor(value * 256));
    return `\x1b[38;2;${r};${g};${b}m`;
  }
  return (
    ["\x1b[1m", "\x1b[3m", "\x1b[4m", `\x1b[48;5;${232 + Math.floor(next() * 24)}m`][
      Math.floor(next() * 4)
    ] ?? ""
  );
}

export function outputLine(next: () => number): string {
  let line = "";
  const words = 4 + Math.floor(next() * 24);
  for (let index = 0; index < words; index += 1)
    line += `${color(next)}${WORDS[Math.floor(next() * WORDS.length)] ?? "x"}\x1b[0m `;
  return `${line}\r\n`;
}

function redraw(next: () => number, rows: number): string {
  let screen = "\x1b[?25l\x1b[H\x1b[2J";
  for (let row = 1; row < rows; row += 1) {
    screen += `\x1b[${row};1H${color(next)}${"│".repeat(1 + Math.floor(next() * 3))}\x1b[0m`;
    screen += outputLine(next).slice(0, -2);
  }
  return `${screen}\x1b[?25h`;
}

/**
 * Flood stream from differ-perf: top rows-1 scroll region with a single status bar at the bottom; each batch emits output lines,
 * updates the status bar, periodically rewrites a progress line with CR and toggles cursor visibility, and redraws the full screen every 40 batches.
 * At 240x70 with 160 batches, the initial batch plus 160 batches yields 161 chunks.
 */
export function floodStream(cols: number, rows: number, batches = 160): string[] {
  void cols;
  const next = random(175);
  const out: string[] = [`\x1b[2J\x1b[H\x1b[1;${rows - 1}r`];
  for (let batch = 0; batch < batches; batch += 1) {
    let chunk = "";
    if (batch % 40 === 39) chunk += redraw(next, rows);
    const lines = 3 + Math.floor(next() * 12);
    for (let line = 0; line < lines; line += 1) chunk += outputLine(next);
    if (batch % 3 === 0)
      chunk += `\x1b[2K\r${color(next)}[${"#".repeat(batch % 60)}${" ".repeat(60 - (batch % 60))}] ${batch}\x1b[0m`;
    if (batch % 7 === 0) chunk += batch % 14 === 0 ? "\x1b[?25l" : "\x1b[?25h";
    chunk += `\x1b7\x1b[${rows};1H\x1b[7m ${WORDS[batch % WORDS.length] ?? ""} · 批 ${batch} · ${Math.floor(next() * 100000)} tokens \x1b[K\x1b[0m\x1b8`;
    out.push(chunk);
  }
  return out;
}

/** Stream covering common editing operations: wide chars, combining graphemes, emoji, tabs, cursor movement, inline erase, insert/delete chars, and soft-wrapped long lines. */
export function featureStream(): string {
  let s = "plain ascii line\r\n";
  s += "宽字符：终端与输入法 ok\r\n";
  s += "组合：é ä 👍🏽 👨‍👩‍👧 end\r\n";
  s += "tab\there\tand\tthere\r\n";
  s += "overwrite XXXXX tail\r\x1b[10Cyyyyy\r\n";
  s += "erase this part\x1b[6D\x1b[K\r\n";
  s += "insert: abcdef\x1b[3D\x1b[2@ZZ\r\n";
  s += "delete: abcdef\x1b[4D\x1b[2P\r\n";
  s += `long ${"0123456789".repeat(30)} wrapped\r\n`;
  s += "\x1b[1;31mred bold\x1b[0m \x1b[4munder\x1b[0m \x1b[7minverse\x1b[0m\r\n";
  s += "cursor\x1b[2A\x1b[5Cup\x1b[2B\r\n";
  for (let line = 0; line < 30; line += 1) s += `filler ${line} ${"·".repeat(line % 17)}\r\n`;
  s += "last line without newline";
  return s;
}
