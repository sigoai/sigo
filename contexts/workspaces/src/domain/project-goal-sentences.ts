// The sentence rule of a Project goal. Server, Web and Mobile must count the same sentences, and `Intl.Segmenter` cannot
// promise that: Hermes has none, and its result elsewhere follows the ICU version of the runtime. This is the default
// sentence segmentation of Unicode (UAX #29, rules SB3 to SB11), which `Intl.Segmenter` follows too.
const PARAGRAPH = "\\n\\r\\u0085\\u2028\\u2029";
const BLANK = `(?:(?![${PARAGRAPH}])\\p{White_Space})`;
const STOP = ".\\u2024\\uFE52\\uFF0E";
const TERMINATOR = `[${STOP}\\p{Sentence_Terminal}]`;
const CLOSE = `(?:(?!${TERMINATOR})[\\p{Ps}\\p{Pe}\\p{Pi}\\p{Pf}"'\\u2E00\\u2E01\\u2E06-\\u2E08\\u2E0B\\u275B-\\u2760\\u{1F676}-\\u{1F678}])`;
const CONTINUE =
  "[,\\-:;\\u037E\\u055D\\u060C\\u060D\\u07F8\\u1802\\u1808\\u2013\\u2014\\u3001\\uFE10\\uFE11\\uFE13\\uFE14\\uFE31\\uFE32\\uFE50\\uFE51\\uFE54\\uFE55\\uFE58\\uFE63\\uFF0C\\uFF0D\\uFF1A\\uFF1B\\uFF64]";
/** Marks and format characters belong to the character before them (SB5). */
const EXTEND = "[\\p{M}\\p{Cf}\\uFF9E\\uFF9F]*";
/** The rules give Georgian letters no case, although Unicode pairs them. */
const CASELESS = "[\\u10D0-\\u10FB\\u10FD-\\u10FF\\u1C90-\\u1CBF]";
const LOWERCASE = `(?!${CASELESS})\\p{Lowercase}`;
const UPPERCASE = `(?!${CASELESS})[\\p{Uppercase}\\p{Lt}]`;

const possibleEnd = new RegExp(
  `\\r\\n|[${PARAGRAPH}]|(${TERMINATOR})${EXTEND}((?:${CLOSE}${EXTEND})*(?:${BLANK}${EXTEND})*)(\\r\\n|[${PARAGRAPH}])?`,
  "gu",
);
const continuesAnySentence = new RegExp(`^(?:${CONTINUE}|${TERMINATOR})`, "u");
const isStop = new RegExp(`^[${STOP}]$`, "u");
const endsWithCasedLetter = new RegExp(`(?:${LOWERCASE}|${UPPERCASE})${EXTEND}$`, "u");
const startsWithUppercase = new RegExp(`^${UPPERCASE}`, "u");
const startsWithDigit = /^[\p{Nd}\u066B\u066C]/u;
const reachesLowercaseFirst = new RegExp(
  `^(?:(?![\\p{Alphabetic}\\u05F3${PARAGRAPH}]|${TERMINATOR})[^]|\\p{M})*${LOWERCASE}`,
  "u",
);

function endsSentence(before: string, terminator: string, trailing: string, after: string) {
  if (continuesAnySentence.test(after)) return false;
  if (!isStop.test(terminator)) return true;
  if (reachesLowercaseFirst.test(after)) return false;
  if (trailing) return true;
  if (startsWithDigit.test(after)) return false;
  return !(endsWithCasedLetter.test(before) && startsWithUppercase.test(after));
}

/** Splits a goal into its sentences. Each keeps the space after it, so that they join to the same text. */
export function projectGoalSentences(summary: string): string[] {
  const sentences: string[] = [];
  let start = 0;
  for (const match of summary.matchAll(possibleEnd)) {
    const [text, terminator, trailing = "", paragraph] = match;
    const end = match.index + text.length;
    const ends =
      terminator === undefined ||
      paragraph !== undefined ||
      endsSentence(summary.slice(0, match.index), terminator, trailing, summary.slice(end));
    if (!ends) continue;
    sentences.push(summary.slice(start, end));
    start = end;
  }
  if (start < summary.length) sentences.push(summary.slice(start));
  return sentences;
}
