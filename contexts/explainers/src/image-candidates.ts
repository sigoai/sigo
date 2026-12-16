// A srcset URL ends at ASCII whitespace, with trailing commas acting as candidate separators.
// Embedded data URLs carry their own commas.
export function* imageCandidates(input: string): Generator<string, void, unknown> {
  let remaining = input;
  while (remaining) {
    remaining = remaining.replace(/^[,\t\n\f\r ]+/, "");
    const match = /^[^\t\n\f\r ]+/.exec(remaining);
    if (!match) return;
    const candidate = match[0].replace(/,+$/, "");
    yield candidate;
    remaining = remaining.slice(match[0].length);
    if (candidate.length < match[0].length) continue;
    const comma = remaining.indexOf(",");
    remaining = comma === -1 ? "" : remaining.slice(comma + 1);
  }
}
