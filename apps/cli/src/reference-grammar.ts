export type ResourceKind = "computer" | "target" | "space" | "tab" | "pane";

export type ReferenceParts = Partial<Record<ResourceKind, string | undefined>>;

export const referenceKinds: readonly ResourceKind[] = [
  "computer",
  "target",
  "space",
  "tab",
  "pane",
];

export const referenceUsage: Record<ResourceKind, string> = {
  computer: "computer",
  target: "computer:target",
  space: "computer[:target]/space",
  tab: "computer[:target]/space/tab",
  pane: "computer[:target]/space/tab.pane",
};

// oxlint-disable-next-line no-control-regex -- Keep terminal control bytes out of displayed references.
export const referenceControlCharacters = /[\u0000-\u001f\u007f-\u009f]/gu;

function parsePart(value: string): string | undefined {
  if (!value) return undefined;
  const decoded = decodeURIComponent(value);
  if (!decoded.trim() || value.search(referenceControlCharacters) !== -1) throw new URIError();
  return decoded;
}

function parseComputer(value: string): ReferenceParts {
  const [computer = "", target = "", ...extra] = value.split(":");
  if (extra.length) throw new URIError();
  return { computer: parsePart(computer), target: parsePart(target) };
}

function parseFinal(value: string, kind: ResourceKind): ReferenceParts {
  if (kind !== "pane") return { [kind]: parsePart(value) };
  const [tabOrPane = "", pane, ...extra] = value.split(".");
  if (extra.length) throw new URIError();
  return pane === undefined
    ? { pane: parsePart(tabOrPane) }
    : { tab: parsePart(tabOrPane), pane: parsePart(pane) };
}

export function parseReference(selector: string, kind: ResourceKind): ReferenceParts | undefined {
  try {
    const path = selector.split("/");
    const first = path[0] ?? "";
    if (kind === "computer" || kind === "target") {
      if (path.length !== 1 || (kind === "computer" && first.includes(":"))) return undefined;
      return kind === "target" && !first.includes(":")
        ? { target: parsePart(first) }
        : parseComputer(first);
    }
    if (kind === "space") {
      if (path.length === 1) {
        return first.includes(":") ? parseComputer(first) : { space: parsePart(first) };
      }
      if (path.length === 2) {
        return { ...parseComputer(first), space: parsePart(path[1] ?? "") };
      }
      return undefined;
    }
    if (path.length === 3) {
      return {
        ...parseComputer(first),
        space: parsePart(path[1] ?? ""),
        ...parseFinal(path[2] ?? "", kind),
      };
    }
    if (path.length === 2) {
      return {
        ...(first.includes(":") ? parseComputer(first) : { space: parsePart(first) }),
        ...parseFinal(path[1] ?? "", kind),
      };
    }
    if (path.length === 1) {
      return first.includes(":") ? parseComputer(first) : parseFinal(first, kind);
    }
    return undefined;
  } catch (error: unknown) {
    if (error instanceof URIError) return undefined;
    throw error;
  }
}

// Preserve Unicode names while escaping the delimiters used at each level.
export function referencePart(value: string, delimiters: RegExp): string {
  return value
    .replaceAll(delimiters, (character) =>
      character === "." ? "%2E" : encodeURIComponent(character),
    )
    .replaceAll(referenceControlCharacters, encodeURIComponent);
}
