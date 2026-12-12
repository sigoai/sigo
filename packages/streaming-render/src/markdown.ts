import remend from "remend";

const QUOTES = /^(?: {0,3}>[ \t]?)+/;
const LIST_MARKER = /^ {0,3}(?:[-+*]|[0-9]{1,9}[.)]) {1,4}/;
const FENCE = /^( {0,3})(`{3,}|~{3,})(.*)$/;

interface OpenFence {
  readonly marker: string;
  readonly prefix: string;
  readonly quotes: number;
  readonly listIndent: string;
}

function openFence(content: string, quotePrefix: string, quotes: number): OpenFence | undefined {
  const listMarker = content.match(LIST_MARKER)?.[0] ?? "";
  const [, indent = "", marker, info] = content.slice(listMarker.length).match(FENCE) ?? [];
  if (!marker || (marker.startsWith("`") && info?.includes("`"))) return undefined;

  const listIndent = " ".repeat(listMarker.length);
  return { marker, prefix: quotePrefix + listIndent + indent, quotes, listIndent };
}

function findOpenFence(source: string): OpenFence | undefined {
  if (!source.includes("```") && !source.includes("~~~")) return undefined;
  const lines = source.split(/\r\n|[\r\n]/);
  if (lines.at(-1) === "") lines.pop();

  let fence: OpenFence | undefined;
  for (const line of lines) {
    const quotePrefix = line.match(QUOTES)?.[0] ?? "";
    const quotes = quotePrefix.split(">").length - 1;
    const content = line.slice(quotePrefix.length);
    if (
      fence &&
      (quotes < fence.quotes || (content.trim() && !content.startsWith(fence.listIndent)))
    ) {
      fence = undefined;
    }
    if (!fence) {
      fence = openFence(content, quotePrefix, quotes);
      continue;
    }

    // Inside a fence, only a marker of the same kind and at least the same length can close it.
    const [, , marker, rest] = content.slice(fence.listIndent.length).match(FENCE) ?? [];
    if (quotes === fence.quotes && marker?.startsWith(fence.marker) && rest?.trim() === "") {
      fence = undefined;
    }
  }
  return fence;
}

/** Prepare a live Markdown render without changing its source text. */
export function completeStreamingMarkdown(source: string): string {
  const fence = findOpenFence(source);
  if (!fence) return remend(source, { linkMode: "text-only" });

  const eol = source.match(/\r\n|[\r\n]/)?.[0] ?? "\n";
  const separator = /[\r\n]$/.test(source) ? "" : eol;
  return source + separator + fence.prefix + fence.marker;
}
