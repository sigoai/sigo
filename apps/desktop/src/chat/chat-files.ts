import { TextView, type TextViewDocument, type TextViewInline } from "nsh/base";

// Files that an agent names in its text (`ChatBlocks`, `files`, decision 0247).

/** The name of the node that a file becomes in the document of a reply. */
export const FILE_NODE = "file";

/** Folders at the top of a disk. Any other `/…` is more likely a command or an address: `/cost`. */
const DISK =
  /^\/(?:Applications|Library|Users|Volumes|etc|home|mnt|opt|private|root|srv|tmp|usr|var|workspace)\//u;
const HOME = /^(?:\/(?:Users|home)\/[^/]+|\/root)(?=\/|$)/u;
/** `:42`, `:42:7`, `:42-50`, `#L42` and `#L42-L50` after a path. */
const LINES = /(?::\d+(?:[:-]\d+)*|#L\d+(?:-L?\d+)?)$/u;
const EXTENSION = /[^/]\.[a-z][a-z\d]{0,11}$/iu;
/** A name alone is a file only with one of these: `console.log` and `event.target` are code. */
const KNOWN_NAME =
  /^[^/]+\.(?:avif|c|cc|cjs|cpp|cs|css|csv|cts|docx?|gif|go|h|heic|html?|ico|java|jpe?g|jsonc?|jsx?|key|kt|lock|m4a|mdx?|mjs|mov|mp[34]|mts|numbers|pages|patch|pdf|php|plist|png|pptx?|proto|py|rb|rs|scss|sh|sql|svg|swift|toml|tsv|tsx?|txt|vue|wav|webp|xlsx?|xml|ya?ml|zip|zsh)$/iu;
/** A pattern, a placeholder or an address, and never one file. */
const NO_FILE = /[*?<>{}|"`\n]|^[a-z][a-z\d+.-]*:|:\/\/|\.\.\./iu;

const WEB_PAGE = /^https?:\/\/[^\s*<>{}]+$/iu;

export function hasExtension(path: string): boolean {
  return EXTENSION.test(path);
}

function join(folder: string, path: string): string {
  const parts: string[] = [];
  for (const part of `${folder}/${path}`.split("/")) {
    if (part === "..") parts.pop();
    else if (part !== "" && part !== ".") parts.push(part);
  }
  return `/${parts.join("/")}`;
}

/**
 * The absolute path of the file that `text` names, or null when it names none. `folder` is where
 * the agent works, `beside` the folder of a name that stands alone. Nobody looks whether it exists.
 */
export function namedFile(text: string, folder: string, beside: string | null): string | null {
  const path = text.replace(LINES, "");
  if (NO_FILE.test(path) || path !== path.trim()) return null;
  // `/usr/bin/env node` is a command; `/Users/ada/My notes.md` is a file.
  if (/\s/u.test(path) && !hasExtension(path)) return null;
  if (path.startsWith("/")) {
    return DISK.test(path) || (folder !== "" && path.startsWith(`${folder}/`))
      ? join("", path)
      : null;
  }
  if (path.startsWith("~/")) {
    const home = HOME.exec(folder)?.[0];
    return home === undefined ? null : join(home, path.slice(2));
  }
  if (!path.includes("/")) {
    return beside !== null && KNOWN_NAME.test(path) ? join(beside, path) : null;
  }
  // `origin/main` and `and/or` have no extension, `pnpm test a/b.ts` is a command.
  return folder !== "" && hasExtension(path) && !/\s/u.test(path) ? join(folder, path) : null;
}

/** What the address of a Markdown link says, as a path. */
function linkedPath(url: string): string {
  try {
    return decodeURIComponent(url.replace(/^file:\/\/(?=\/)/u, ""));
  } catch {
    // A `%` that encodes nothing is a part of the name.
    return url;
  }
}

/** A reply as a document, in which every file the agent names is a node of its own. */
export function readReply(markdown: string, folder: string, streaming: boolean): TextViewDocument {
  let beside: string | null = null;
  const fileNode = (path: string, content: TextViewInline[], shown: string): TextViewInline => {
    if (shown.startsWith("/") || shown.startsWith("~/")) {
      beside = path.slice(0, path.lastIndexOf("/"));
    }
    return { type: "custom", name: FILE_NODE, attributes: { path }, content };
  };
  const read = (node: TextViewInline): TextViewInline => {
    if (node.type === "code") {
      // An address in the look of code, such as a server the agent started, is still a link.
      if (WEB_PAGE.test(node.code)) return { type: "link", url: node.code, content: [node] };
      const path = namedFile(node.code, folder, beside);
      return path === null ? node : fileNode(path, [node], node.code);
    }
    if (node.type === "link") {
      const shown = linkedPath(node.url);
      const path = namedFile(shown, folder, folder || null);
      return path === null ? node : fileNode(path, node.content, shown);
    }
    return "content" in node && node.content ? { ...node, content: node.content.map(read) } : node;
  };
  /** Text stands in many kinds of blocks, always under `content` or `summary`. */
  const walk = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(walk);
    if (typeof value !== "object" || value === null) return value;
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => [
        key,
        (key === "content" || key === "summary") && Array.isArray(inner)
          ? inner.map(read)
          : walk(inner),
      ]),
    );
  };
  return walk(TextView.parse(markdown, { streaming })) as TextViewDocument;
}
