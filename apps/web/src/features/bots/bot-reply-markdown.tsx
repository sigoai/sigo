import { completeStreamingMarkdown } from "@sigo/streaming-render";
import type { ReactNode } from "react";
import {
  Streamdown,
  parseMarkdownIntoBlocks,
  type Components,
  type ExtraProps,
  type StreamdownProps,
} from "streamdown";

import { MarkdownPre } from "../../ui/code/markdown-pre.tsx";
import { thinScrollPointer } from "../../ui/index.ts";

const ALLOWED_PROTOCOLS = new Set(["https:", "http:", "mailto:"]);
const REHYPE_PLUGINS: NonNullable<StreamdownProps["rehypePlugins"]> = [];
const REHYPE_OPTIONS = { allowDangerousHtml: false };
const LINK_SAFETY = { enabled: false };
const HIDDEN_ELEMENTS = ["img"];

function safeLink(url: string, key: string, node: Readonly<{ tagName: string }>) {
  if (key !== "href" || node.tagName !== "a") return null;
  try {
    const parsed = new URL(url);
    return ALLOWED_PROTOCOLS.has(parsed.protocol) ? parsed.href : null;
  } catch {
    return null;
  }
}

function BotLink({
  href,
  children,
}: ExtraProps & { href?: string | undefined; children?: ReactNode }) {
  return href ? (
    <a href={href} target="_blank" rel="noopener noreferrer" className="text-fg underline">
      {children}
    </a>
  ) : (
    <span>{children}</span>
  );
}

function BotTable({ children }: ExtraProps & { children?: ReactNode }) {
  return (
    <div {...thinScrollPointer} className="thin-scroll max-w-full overflow-x-auto">
      <table className="w-max border-collapse text-left">{children}</table>
    </div>
  );
}

function BotPre({ children }: ExtraProps & { children?: ReactNode }) {
  return <MarkdownPre>{children}</MarkdownPre>;
}

const COMPONENTS: Components = {
  a: BotLink,
  pre: BotPre,
  code: "code",
  // The session Chat's inline code (ChatThread board): mono 13px in accent on fill-regular.
  inlineCode: ({ children }) => (
    <code className="rounded-inner bg-fill-regular px-1.5 py-px font-mono text-body text-accent">
      {children}
    </code>
  ),
  table: BotTable,
  p: "p",
  strong: "strong",
  em: "em",
  ol: "ol",
  ul: "ul",
  li: "li",
  h1: "h1",
  h2: "h2",
  h3: "h3",
  h4: "h4",
  h5: "h5",
  h6: "h6",
};

function splitLiveMarkdown(source: string): string[] {
  const blocks = parseMarkdownIntoBlocks(source);
  const tail = blocks.at(-1);
  if (tail !== undefined) blocks[blocks.length - 1] = completeStreamingMarkdown(tail);
  return blocks;
}

export function BotReplyMarkdown({ text, live = false }: { text: string; live?: boolean }) {
  return (
    <Streamdown
      className="flex min-w-0 flex-col gap-2.5 text-body-xl wrap-break-word text-fg [&_:is(h1,h2,h3,h4,h5,h6)]:font-semibold [&_:is(ol,ul)]:pl-5 [&_:is(td,th)]:border [&_:is(td,th)]:border-line-hair [&_:is(td,th)]:px-3 [&_:is(td,th)]:py-1 [&_blockquote]:border-l [&_blockquote]:border-line-hair [&_blockquote]:pl-3 [&_h1]:text-title-lg [&_h2]:text-title [&_ol]:list-decimal [&_th]:bg-fill-regular [&_ul]:list-disc"
      mode={live ? "streaming" : "static"}
      parseIncompleteMarkdown={false}
      parseMarkdownIntoBlocksFn={splitLiveMarkdown}
      components={COMPONENTS}
      skipHtml
      disallowedElements={HIDDEN_ELEMENTS}
      rehypePlugins={REHYPE_PLUGINS}
      remarkRehypeOptions={REHYPE_OPTIONS}
      urlTransform={safeLink}
      linkSafety={LINK_SAFETY}
      controls={false}
    >
      {text}
    </Streamdown>
  );
}
