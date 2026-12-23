/** The address a Markdown link may open: web and mail only. Anything else is drawn as plain text. */
export function linkTarget(href: string): string | undefined {
  if (!/^(?:https?:\/\/|mailto:)/i.test(href) || /[\s\\]/.test(href)) return undefined;
  try {
    const url = new URL(href);
    if (url.protocol === "mailto:" ? !url.pathname : !url.hostname) return undefined;
    return url.href;
  } catch {
    return undefined;
  }
}
