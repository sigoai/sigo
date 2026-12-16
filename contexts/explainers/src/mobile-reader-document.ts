import { PUBLIC_REVIEW_BRIDGE_HASH } from "./public-review-bridge.ts";
import { EXPLAINER_READER_HASH } from "./reader-bridge.ts";
import { staticExplainerDocument } from "./reader-document.ts";

const readerRelay = `(() => {
  const child = document.querySelector("iframe");
  const pending = new Map();
  let notification = 0;
  const selectionKinds = new Set(["explainer-selection-page", "explainer-selection",
    "explainer-selection-clear", "explainer-selection-position"]);
  window.sigoTakeReaderEvents = () => {
    const messages = [...pending.values()];
    pending.clear();
    return messages;
  };
  window.sigoReaderCommand = (encoded) => {
    let command;
    try { command = JSON.parse(encoded); } catch { return; }
    if (command?.kind === "explainer-marks" && !Array.isArray(command.locations)) return;
    if (!["explainer-marks", "explainer-change", "explainer-review-finding"].includes(command?.kind)) return;
    child.contentWindow.postMessage(command, "*");
  };
  addEventListener("message", (event) => {
    if (event.source !== child.contentWindow || event.origin !== "null") return;
    const message = event.data;
    if (selectionKinds.has(message?.kind) && document.body.dataset.mode === "reader") {
      const encoded = JSON.stringify(message);
      if (encoded.length > (message.kind === "explainer-selection-page" ? 2 * 1024 * 1024 : 4096)) return;
      if (window.webkit?.messageHandlers?.sigoReaderEvent) {
        window.webkit.messageHandlers.sigoReaderEvent.postMessage(encoded);
      } else {
        const key = message.kind === "explainer-selection-clear" ? "explainer-selection" : message.kind;
        pending.delete(key);
        pending.set(key, encoded);
        location.href = "sigo-explainer:event#" + ++notification;
      }
      return;
    }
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
  });
})();`;

function wrapMobileDocument(document: string, fontScale: number, mode: "reader" | "review") {
  const size = Math.min(3, Math.max(1, fontScale)) * 100;
  const hashes = [
    `'${EXPLAINER_READER_HASH}'`,
    ...(mode === "review" ? [`'${PUBLIC_REVIEW_BRIDGE_HASH}'`] : []),
  ].join(" ");
  const source = document
    .replace(
      "</head>",
      `<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="sigo-text-scale" content="${size}"></head>`,
    )
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;");
  return `<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; frame-src 'self' about:; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:; script-src 'nonce-sigo-reader' ${hashes}; base-uri 'none'; form-action 'none'">
<style>html,body{margin:0;width:100%;height:100%;overflow:hidden}iframe{display:block;border:0;width:100%;height:100%}</style>
</head><body data-mode="${mode}"><iframe title="Explainer content" sandbox="allow-scripts" referrerpolicy="no-referrer" srcdoc="${source}"></iframe>
<script nonce="sigo-reader">${readerRelay}</script></body></html>`;
}

export function mobileExplainerDocument(
  html: string,
  match: string | undefined,
  fontScale: number,
): string {
  return wrapMobileDocument(staticExplainerDocument(html, 0, match), fontScale, "reader");
}

/** Wrap the immutable server-prepared preview, including its review markers and CSP. */
export function mobileExplainerReviewDocument(reviewDocument: string, fontScale: number): string {
  return wrapMobileDocument(reviewDocument, fontScale, "review");
}
