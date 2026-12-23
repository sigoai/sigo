// Chat sends an image as its saved path in front of the words (ADR-0027, decision 0090). The Host
// daemon quotes the path for the terminal's shell: `'...'` for POSIX (`'\''` stands for a quote)
// or `"..."` for Windows.

const QUOTED_IMAGE =
  /^(?:'(?:[^']|'\\'')+\.(?:png|jpe?g|gif|webp)'|"[^"]+\.(?:png|jpe?g|gif|webp)")(?=\s|$)/iu;

export interface SentMessage {
  /** The quoted paths the message starts with, as they were sent. */
  readonly images: readonly string[];
  readonly text: string;
}

/** Splits a sent message into the images it starts with and the words after them. */
export function splitSentMessage(message: string): SentMessage {
  const images: string[] = [];
  let rest = message;
  for (;;) {
    const image = QUOTED_IMAGE.exec(rest)?.[0];
    if (image === undefined) return { images, text: rest };
    images.push(image);
    rest = rest.slice(image.length).trimStart();
  }
}

/** The message that carries `images` (already quoted) ahead of `text`. */
export function joinSentMessage({ images, text }: SentMessage): string {
  return [...images, text].filter((part) => part.length > 0).join(" ");
}
