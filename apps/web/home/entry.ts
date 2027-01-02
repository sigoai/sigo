import { officialApiOrigin, tokenKey } from "../src/features/account/official-site.ts";
import { playSky } from "./sky-player.ts";

function showHome() {
  const api = officialApiOrigin(location.origin);
  if (!api || location.pathname !== "/" || location.search || location.hash) return false;
  if ("sigoDesktopBridge" in window) return false;
  try {
    return !localStorage.getItem(tokenKey(new URL(api)));
  } catch {
    return true;
  }
}

function visitor() {
  const ua = navigator.userAgent;
  if (/Android/i.test(ua)) return "android";
  if (
    /iPhone|iPad|iPod/i.test(ua) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
  )
    return "ios";
  return /Macintosh|Mac OS X/i.test(ua) ? "mac" : "other";
}

// The parser leaves template resources inert. Run Start's classic scripts before
// its entry module, just as parsing the original SPA shell would.
async function openWorkbench() {
  const head = document.querySelector<HTMLTemplateElement>("#app-head")!;
  const body = document.querySelector<HTMLTemplateElement>("#app-body")!;
  const scripts = [
    ...head.content.querySelectorAll("script"),
    ...body.content.querySelectorAll("script"),
  ];
  const pending = scripts.map((source) => {
    const marker = document.createComment("script");
    source.replaceWith(marker);
    return { source, marker };
  });
  const ground = document.querySelector("#ground")!;
  document.head.replaceChildren(ground, head.content);
  document.body.replaceChildren(body.content);
  for (const { source, marker } of pending.sort(
    (a, b) => Number(a.source.type === "module") - Number(b.source.type === "module"),
  )) {
    await new Promise<void>((resolve, reject) => {
      const script = document.createElement("script");
      for (const attr of source.attributes) script.setAttribute(attr.name, attr.value);
      script.addEventListener("load", () => resolve(), { once: true });
      script.addEventListener("error", () => reject(new Error("Workbench script unavailable")), {
        once: true,
      });
      marker.replaceWith(script);
    });
  }
}

if (showHome()) {
  document.documentElement.dataset.visitor = visitor();
  const canvas = document.querySelector<HTMLCanvasElement>(".wh-sky canvas");
  const button = document.querySelector<HTMLButtonElement>(".wh-pause");
  if (canvas && button) playSky(canvas, button);
} else {
  void openWorkbench().catch(() => {
    document.body.textContent = "Sigo could not load. Check your connection and reload the page.";
  });
}
