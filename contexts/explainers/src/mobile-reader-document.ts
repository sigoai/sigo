import { EXPLAINER_READER_HASH } from "./reader-bridge.ts";
import { staticExplainerDocument } from "./reader-document.ts";

const externalLinkRelay = `addEventListener("message", (event) => {
  const child = document.querySelector("iframe");
  if (event.source !== child.contentWindow || event.origin !== "null") return;
  const message = event.data;
  if (message?.kind !== "explainer-link" || typeof message.url !== "string" ||
      message.url.length > 4096) return;
  let url;
  try { url = new URL(message.url); } catch { return; }
  if (!["http:", "https:"].includes(url.protocol)) return;
  if (window.webkit?.messageHandlers?.sigoExternalLink) {
    window.webkit.messageHandlers.sigoExternalLink.postMessage(url.href);
  } else {
    location.href = "sigo-explainer:external#" + encodeURIComponent(url.href);
  }
});`;

export function mobileExplainerDocument(
  html: string,
  match: string | undefined,
  fontScale: number,
): string {
  const size = Math.min(3, Math.max(1, fontScale)) * 100;
  const document = staticExplainerDocument(html, 0, match).replace(
    "</head>",
    `<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="sigo-text-scale" content="${size}"></head>`,
  );
  const source = document.replaceAll("&", "&amp;").replaceAll('"', "&quot;");
  return `<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; frame-src 'self' about:; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:; script-src 'nonce-sigo-reader' '${EXPLAINER_READER_HASH}'; base-uri 'none'; form-action 'none'">
<style>html,body{margin:0;width:100%;height:100%;overflow:hidden}iframe{display:block;border:0;width:100%;height:100%}</style>
</head><body><iframe title="Explainer content" sandbox="allow-scripts" referrerpolicy="no-referrer" srcdoc="${source}"></iframe>
<script nonce="sigo-reader">${externalLinkRelay}</script></body></html>`;
}
