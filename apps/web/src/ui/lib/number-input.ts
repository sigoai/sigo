/**
 * Pure rules for numeric input - zero React / zero DOM.
 *
 * The presentation layer (`ui/number-field.tsx`) handles only rendering and event wiring;
 * what counts as a valid editing state lives here.
 */

/** Rejection return value for `onChange`. Returning it rejects the edit, keeps the controlled value unchanged, and displays `message`. */
export interface NumberInputRejection {
  readonly rejected: true;
  readonly message?: string | undefined;
}

/** Builds a rejection result. In `onChange`, simply `return rejectEdit(msg)`. */
export function rejectEdit(message?: string): NumberInputRejection {
  return { rejected: true, message };
}

/**
 * Sanitization strategy (controls per-keystroke sanitized output only, independent of the bulk-insert gate).
 * - `permissive`: strips only non-numeric characters and preserves intermediate user states (such as `00.5`).
 * - `strict-decimal`: also normalizes leading zeroes (`00.5` -> `0.5`).
 */
export type NumberInputParse = "permissive" | "strict-decimal";

export interface NumberInputRules {
  readonly allowNegative?: boolean;
  readonly parse?: NumberInputParse;
  /** `false` accepts integers only: strips decimal points during sanitization and rejects bulk chunks containing `.`. Defaults to `true`. */
  readonly allowDecimal?: boolean;
  /** Max decimal places: truncates excess digits during sanitization (no rounding), consistently for typing and pasting. */
  readonly maxDecimals?: number;
}

function stripNonNumeric(raw: string, allowNegative: boolean, allowDecimal: boolean): string {
  const negative = allowNegative && raw.startsWith("-");
  const cleaned = raw.replace(allowDecimal ? /[^\d.]/g : /[^\d]/g, "");
  if (!allowDecimal) return negative ? `-${cleaned}` : cleaned;
  const firstDot = cleaned.indexOf(".");
  const decimal =
    firstDot === -1
      ? cleaned
      : cleaned.slice(0, firstDot + 1) + cleaned.slice(firstDot + 1).replace(/\./g, "");
  return negative ? `-${decimal}` : decimal;
}

/** `00.5` -> `0.5`; preserves valid intermediate states such as `""`, `.`, and `-`. */
function normalizeLeadingZeroes(value: string): string {
  if (value === "" || value === "." || value === "-") return value;
  const negative = value.startsWith("-");
  const unsigned = negative ? value.slice(1) : value;
  const [integer = "", fraction] = unsigned.split(".");
  const normalizedInteger = integer.replace(/^0+(?=\d)/, "");
  const normalized =
    fraction === undefined ? normalizedInteger : `${normalizedInteger}.${fraction}`;
  return negative ? `-${normalized}` : normalized;
}

/** Truncates decimal places without rounding; returns unchanged if there is no decimal point or no limit. */
function truncateDecimals(value: string, maxDecimals: number): string {
  const dot = value.indexOf(".");
  if (dot === -1) return value;
  return value.slice(0, dot + 1 + maxDecimals);
}

/** Sanitizes any input string into a valid editing-state numeric string. */
export function sanitizeNumberInput(raw: string, rules: NumberInputRules = {}): string {
  const { allowNegative = false, parse = "permissive", allowDecimal = true, maxDecimals } = rules;
  const stripped = stripNonNumeric(raw, allowNegative, allowDecimal);
  const normalized = parse === "strict-decimal" ? normalizeLeadingZeroes(stripped) : stripped;
  return maxDecimals === undefined ? normalized : truncateDecimals(normalized, maxDecimals);
}

/**
 * Checks whether an inserted chunk is valid: after stripping grouping commas, it must be a standard decimal.
 * Any mixed non-numeric characters (letters / spaces / exponents) reject the entire chunk rather than stripping characters.
 */
export function isInsertedChunkAcceptable(
  chunk: string,
  rules: Pick<NumberInputRules, "allowNegative" | "allowDecimal"> = {},
): boolean {
  const withoutGrouping = chunk.replace(/,/g, "");
  const { allowNegative = false, allowDecimal = true } = rules;
  if (!allowDecimal) {
    return allowNegative ? /^-?\d*$/.test(withoutGrouping) : /^\d*$/.test(withoutGrouping);
  }
  return allowNegative
    ? /^-?\d*(?:\.\d*)?$/.test(withoutGrouping)
    : /^\d*(?:\.\d*)?$/.test(withoutGrouping);
}

/** Strips shared prefix and suffix between previous and next values to isolate the inserted chunk (also works when replacing a selection). */
export function diffInsertedChunk(previous: string, next: string): string {
  const limit = Math.min(previous.length, next.length);
  let prefix = 0;
  while (prefix < limit && previous[prefix] === next[prefix]) prefix += 1;
  let suffix = 0;
  while (
    suffix < limit - prefix &&
    previous[previous.length - 1 - suffix] === next[next.length - 1 - suffix]
  ) {
    suffix += 1;
  }
  return next.slice(prefix, next.length - suffix);
}

/** `inputType` values that inherently insert a whole chunk at once (paste / drop / autocorrect / autofill). */
const BULK_INSERT_INPUT_TYPES: ReadonlySet<string> = new Set([
  "insertFromPaste",
  "insertFromPasteAsQuotation",
  "insertFromDrop",
  "insertFromYank",
  "insertReplacementText",
]);

/** The two fields on native `InputEvent` relevant to inserted-chunk detection. */
export interface EditInsertionHint {
  readonly inputType?: string | undefined;
  readonly data?: string | null | undefined;
}

/** Reads insertion hint fields from a native `input` event. */
export function readInsertionHint(nativeEvent: Event): EditInsertionHint {
  const { inputType, data } = nativeEvent as Partial<InputEvent>;
  return { inputType, data };
}

/**
 * Multi-character bulk-insert gate: when an edit inserts more than one character at once (or `inputType` is itself a bulk insert),
 * the inserted chunk must pass `isInsertedChunkAcceptable`; otherwise the whole edit is rejected and the controlled value stays unchanged.
 * Single-character typing is always allowed through to `sanitizeNumberInput`.
 */
export function isEditAcceptable(
  previous: string,
  next: string,
  rules: Pick<NumberInputRules, "allowNegative" | "allowDecimal"> = {},
  hint: EditInsertionHint = {},
): boolean {
  const chunk = typeof hint.data === "string" ? hint.data : diffInsertedChunk(previous, next);
  const bulk =
    (hint.inputType !== undefined && BULK_INSERT_INPUT_TYPES.has(hint.inputType)) ||
    chunk.length > 1;
  return !bulk || isInsertedChunkAcceptable(chunk, rules);
}

/** Blurred display projection (raw string, no grouping commas); falls back to the raw value if the formatter throws. */
export function formatForDisplay(value: string, display?: (v: string) => string): string {
  if (!display) return value;
  try {
    return display(value);
  } catch {
    return value;
  }
}
