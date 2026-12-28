// Links in replies say where they go: an agent repeats text from the web, and a link can be dressed up as another address.

/** The parts of a hast node that this reads and writes. */
interface Node {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: Node[];
}

const PROTOCOLS = new Set(["https:", "http:", "mailto:"]);

/** The address a link may open, or nothing. */
export function safeUrl(url: string): URL | undefined {
  const parsed = URL.canParse(url) ? new URL(url) : undefined;
  return parsed && PROTOCOLS.has(parsed.protocol) ? parsed : undefined;
}

/** Bidi controls and characters that draw nothing. */
const HIDDEN =
  /[\u00ad\u061c\u180e\u200b\u200e\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g;
/** Joiners between Latin, Greek or Cyrillic characters draw nothing; emoji and other scripts need them. */
const JOINERS =
  /(?<=^|[\p{ASCII}\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}])[\u200c\u200d]+/gu;

/** A text without the characters that draw nothing or turn it around. */
export const withoutHiddenCharacters = (text: string): string =>
  text.replace(HIDDEN, "").replace(JOINERS, "");

/** Addresses in a text: with a scheme, an email, or a host name such as `example.com/path`. */
const ADDRESS =
  /(?:[a-z]+:\/\/|mailto:)[^\s<>"]+|(?:[^\s<>"/@]+@)?(?:[\p{L}\p{N}-]+\.)+\p{L}{2,}(?::\d+)?(?:\/[^\s<>"]*)?/giu;

const host = (url: URL): string => url.host.replace(/^www\./, "");
const path = (url: URL): string => (url.pathname + url.search + url.hash).replace(/\/$/, "");

function names(address: string, target: URL): boolean {
  const written = address.replace(/[.,;:!?)\]'\u2026]+$/, "");
  const email = !written.includes("://") && written.includes("@");
  if (email || target.protocol === "mailto:")
    return (
      target.protocol === "mailto:" &&
      written.replace(/^mailto:/i, "").toLowerCase() === target.pathname.toLowerCase()
    );
  const url = written.includes("://") ? written : `https://${written}`;
  if (!URL.canParse(url)) return false;
  const shown = new URL(url);
  // A path that is cut short, or left out, still names its host.
  return host(shown) === host(target) && path(target).startsWith(path(shown));
}

/** The link's text is not the whole truth about where it goes. */
function misleads(text: string, target: URL): boolean {
  if (target.username || target.password) return true;
  // Letters of another script that look like Latin ones.
  if (target.host.includes("xn--")) return true;
  return (text.match(ADDRESS) ?? []).some((address) => !names(address, target));
}

function textOf(node: Node): string {
  if (node.type === "text") return node.value ?? "";
  return (node.children ?? []).map(textOf).join("");
}

function clean(node: Node): void {
  if (node.type === "text") node.value = withoutHiddenCharacters(node.value ?? "");
  node.children?.forEach(clean);
}

function visit(node: Node): void {
  if (node.tagName !== "a") return node.children?.forEach(visit);
  clean(node);
  const href = node.properties?.href;
  const target = typeof href === "string" ? safeUrl(href) : undefined;
  if (target && misleads(textOf(node), target))
    (node.children ??= []).push({ type: "text", value: ` (${target.href})` });
}

/** Rehype plugin: takes hidden characters out of links, and adds the destination to one that names another address. */
export function rehypeHonestLinks() {
  return (tree: Node): void => visit(tree);
}
