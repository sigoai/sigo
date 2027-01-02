// The newest words of an answer come out of the gray (BotReply board, design decision 0277). The color is laid over the
// text with the CSS Custom Highlight API, so no word is rendered again for it. A browser without it shows full color.

/** From the newest words to the oldest of them. Each has its color in `styles.css`. */
const FADES = ["fresh-words-1", "fresh-words-2", "fresh-words-3", "fresh-words-4"] as const;

interface Faded {
  readonly name: (typeof FADES)[number];
  readonly range: Range;
}

/** The last `count` code units of the text in `root`. */
export function fadedEnd(root: Node, count: number): readonly Faded[] {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const size = Math.max(1, Math.ceil(count / FADES.length));
  const faded: Faded[] = [];
  let passed = 0;
  for (let node = walker.lastChild(); node instanceof Text && passed < count;) {
    let end = node.length;
    while (end > 0 && passed < count) {
      const step = Math.floor(passed / size);
      const taken = Math.min(end, (step + 1) * size - passed, count - passed);
      const range = new Range();
      range.setStart(node, end - taken);
      range.setEnd(node, end);
      faded.push({ name: FADES[step] ?? "fresh-words-4", range });
      end -= taken;
      passed += taken;
    }
    node = walker.previousNode();
  }
  return faded;
}

/** Lays the color over the end of one text. Each text on the page has its own. */
export function createFreshWords(): {
  /** `count` is how many code units at the end are new; 0 takes the color away. */
  show(root: Node | null, count: number): void;
} {
  let shown: readonly Faded[] = [];
  return {
    show(root, count) {
      if (typeof Highlight === "undefined") return;
      for (const { name, range } of shown) CSS.highlights.get(name)?.delete(range);
      shown = root && count > 0 ? fadedEnd(root, count) : [];
      for (const { name, range } of shown) {
        const highlight = CSS.highlights.get(name) ?? new Highlight();
        CSS.highlights.set(name, highlight.add(range));
      }
    },
  };
}
