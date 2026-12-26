// The same set as `crates/sigo-types/src/reveal.rs`; both are tested against
// `packages/golden-vectors/vectors/text/hidden-characters.json`. The two joiners are ordinary inside
// emoji and several scripts, and hidden at the start and after ASCII.
const HIDDEN_CHARACTERS =
  // oxlint-disable-next-line no-control-regex -- control characters are what this looks for
  /[\u{0}-\u{8}\u{b}-\u{1f}\u{7f}-\u{9f}\u{ad}\u{61c}\u{115f}\u{1160}\u{180e}\u{200b}\u{200e}\u{200f}\u{2028}-\u{202e}\u{2060}-\u{2064}\u{2066}-\u{2069}\u{3164}\u{feff}\u{ffa0}\u{e0000}-\u{e007f}]|\u{34f}|(?<=^|[\u{0}-\u{7f}])[\u{200c}\u{200d}]/gu;

/**
 * Shows characters that draw nothing or reorder their neighbors as code points, so that text from
 * an MCP server cannot read differently from what the model gets.
 */
export function revealHiddenCharacters(text: string): string {
  return text.replace(
    HIDDEN_CHARACTERS,
    (character) => `\\u{${(character.codePointAt(0) ?? 0).toString(16)}}`,
  );
}
