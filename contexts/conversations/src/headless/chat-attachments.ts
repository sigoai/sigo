// What a user message carries besides its words (decisions 0089, 0090): Chat types an image as its saved path, quoted
// for the terminal's shell, in front of the text (ADR-0027), and a file as `@path`, which is what the agent reads.

/** A path quoted for a POSIX shell (`'\''` stands for a quote) or for Windows (`"..."`), then a space or the end. */
const QUOTED_PATH = /^(?:'((?:[^']|'\\'')+)'|"([^"]+)")(?:\s+|$)/u;
/** The image types Chat saves (`terminalImageExtensions`). */
const IMAGE_FILE = /\.(?:png|jpe?g|gif|webp)$/iu;
/** `@` at the start or after a space, then a path with a `/` or `.`, without the punctuation that ends a sentence. */
const MENTION = /(^|\s)@([^\s@]*[./][^\s@]*?)(?=[,;:!?)]*(?:\s|$))/gu;

/** The images a message starts with, as Chat sent them, and the text after them. */
export function sentImages(text: string): { readonly images: string[]; readonly text: string } {
  const images: string[] = [];
  let rest = text;
  for (;;) {
    const match = QUOTED_PATH.exec(rest);
    const path = match && (match[1]?.replaceAll("'\\''", "'") ?? match[2]);
    if (!match || !path || !IMAGE_FILE.test(path)) break;
    images.push(path);
    rest = rest.slice(match[0].length);
  }
  return { images, text: rest };
}

/** The text with each `@path` file reference split out, in order. */
export function mentionParts(text: string): (string | { readonly mention: string })[] {
  const parts: (string | { readonly mention: string })[] = [];
  let from = 0;
  for (const match of text.matchAll(MENTION)) {
    const start = match.index + (match[1] ?? "").length;
    if (start > from) parts.push(text.slice(from, start));
    const mention = match[2] ?? "";
    parts.push({ mention });
    from = start + 1 + mention.length;
  }
  if (from < text.length) parts.push(text.slice(from));
  return parts;
}
