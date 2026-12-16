import { EXPLAINER_READER_BRIDGE } from "./reader-bridge.ts";

export const PUBLIC_REVIEW_BRIDGE: string =
  EXPLAINER_READER_BRIDGE +
  `
(() => {
  if (self === parent || self.origin !== "null") return;
  const findings = [...document.querySelectorAll("[data-sigo-finding]")];
  for (const mark of findings) {
    mark.style.cssText = "display:inline-block;min-inline-size:1.4em;text-align:center;border-radius:50%;background:Mark;color:MarkText;margin-inline:.25em;font-weight:bold";
  }
  for (const mark of document.querySelectorAll("[data-sigo-change]")) {
    const kind = mark.getAttribute("data-sigo-change-kind");
    const accent = kind === "added" ? "green" : kind === "removed" ? "red" : "orange";
    mark.style.setProperty("background-color", "color-mix(in srgb, " + accent + " 17%, Canvas)", "important");
    mark.style.setProperty("text-decoration", kind === "removed" ? "line-through" : "none", "important");
  }
  addEventListener("message", (event) => {
    if (event.source !== parent || event.data?.kind !== "explainer-review-finding" ||
        !Number.isSafeInteger(event.data.id)) return;
    const target = findings.find((node) => Number(node.getAttribute("data-sigo-finding")) === event.data.id);
    if (!target) return;
    for (const node of findings) {
      node.toggleAttribute("data-sigo-finding-current", node === target);
      node.style.outline = node === target ? "2px solid currentColor" : "";
    }
    target.scrollIntoView({ block: "center" });
  });
})();`;

export const PUBLIC_REVIEW_BRIDGE_HASH = "sha256-r8ZpELWxYY/C9VyWCH0y3fEU40DHx5vtDvGvUSn7S3w=";
