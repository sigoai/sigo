import { CHAT_APP_GLYPHS, type AccountBlock } from "@sigo/chat-apps/headless";

/** The mark of a chat app, bare and in the color of the text (decision 0134). */
export function ChatAppMark({ app }: { readonly app: AccountBlock["app"] }) {
  const { viewBox, paths } = CHAT_APP_GLYPHS[app];
  return (
    <svg viewBox={viewBox} fill="currentColor" aria-hidden="true" className="size-4 shrink-0">
      {paths.map((path) => (
        <path key={path} fillRule="evenodd" d={path} />
      ))}
    </svg>
  );
}
