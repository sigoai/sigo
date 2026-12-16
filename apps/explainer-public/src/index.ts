import { ELEVATION, FONT_SANS, tokenColor } from "@sigo/design-tokens";
import {
  EXPLAINER_READER_HASH,
  publicRemovalKey,
  publicReportProjectionSchema,
  removedPublicProjectionSchema,
  type PublicReportIntake,
  type PublicReportResult,
  type PublicExplainerCopy,
} from "@sigo/explainers/contract";
import { z } from "zod";

import { reportPanel, reportPanelCss, reportStatuses } from "./report-panel.ts";
import { submitReport } from "./report-request.ts";

interface Env {
  EXPLAINER_PUBLIC_CONTENT: Pick<R2Bucket, "get">;
  SIGO_PUBLIC_EXPLAINERS_ENABLED?: string;
  EXPLAINER_REPORT_INTAKE?: PublicReportIntake;
}

const date = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" });
const route = /^\/e\/([a-f0-9-]{36})(?:\/content\/([1-9]\d*))?$/;
const colorNames = [
  "surface-canvas",
  "surface-card",
  "surface-popover",
  "line-hair",
  "line-input",
  "line-overlay",
  "fg",
  "fg-muted",
  "fg-subtle",
  "fg-on-popover",
  "accent",
  "fg-on-accent",
  "fill-regular",
] as const;
const basePolicy =
  "default-src 'none'; connect-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'";
const contentPolicy = `sandbox allow-scripts; ${basePolicy.replace("frame-ancestors 'none'", "frame-ancestors 'self'")}; script-src '${EXPLAINER_READER_HASH}'; img-src data:; font-src data:; media-src data:; frame-src 'none'`;
const headers = {
  "Cache-Control": "no-store",
  "X-Robots-Tag": "noindex, nofollow, noarchive",
  "X-Content-Type-Options": "nosniff",
  "X-DNS-Prefetch-Control": "off",
  "Referrer-Policy": "no-referrer",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
};

function escape(text: string) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function colors(mode: "web-light" | "web-dark") {
  return colorNames
    .map((name) => {
      const color = tokenColor(name, mode);
      return color ? `--${name}:color(srgb ${color.r} ${color.g} ${color.b} / ${color.alpha})` : "";
    })
    .join(";");
}

const css = `
  ${reportPanelCss}
  :root { color-scheme: light; ${colors("web-light")}; --elevation-modal: ${ELEVATION.modal["web-light"]} }
  @media (prefers-color-scheme: dark) { :root { color-scheme: dark; ${colors("web-dark")}; --elevation-modal: ${ELEVATION.modal["web-dark"]} } }
  body { margin: 0; height: 100vh; height: 100dvh; display: flex; flex-direction: column; background: var(--surface-canvas); color: var(--fg); font-family: ${FONT_SANS} }
  main { flex: 1; min-height: 0 }
  iframe { display: block; width: 100%; height: 100%; border: 0 }
  footer { flex: none; min-height: 2.75rem; box-sizing: border-box; display: flex; align-items: center; gap: .25rem 1rem; padding: .5rem 1.25rem; background: var(--surface-card); box-shadow: 0 -1px 0 var(--line-hair); color: var(--fg-muted); font-size: .78125rem; line-height: 1.125rem }
  footer a { display: inline-flex; align-items: center; gap: .375rem; color: var(--fg); font-weight: 600; text-decoration: none }
  .off { display: grid; place-content: center; justify-items: center; gap: .375rem; padding: 2rem; text-align: center }
  .off h1 { margin: 0; font-size: 1.375rem; line-height: 1.875rem; font-weight: 620; letter-spacing: -.015em }
  .off p { margin: 0; color: var(--fg-muted); font-size: .9375rem; line-height: 1.4375rem }
  @media (max-width: 32.5rem) { footer { flex-wrap: wrap; padding: .625rem 1.25rem max(1.625rem, env(safe-area-inset-bottom)) } .verify { width: 100% } }
`;

function respond(
  request: Request,
  body: BodyInit | null,
  status: number,
  contentType: string,
  policy: string,
) {
  return new Response(request.method === "HEAD" ? null : body, {
    status,
    headers: {
      ...headers,
      "Content-Type": contentType,
      "Content-Security-Policy": policy,
    },
  });
}

type ShellState = {
  slug: string;
  copy?: PublicExplainerCopy;
  projection?: string;
  removed?: boolean;
  report?: boolean;
  result?: PublicReportResult;
};

const off = {
  title: "This link is turned off",
  explanation: "Ask the person who sent it to you for a new one.",
};
const removed = {
  title: "This page was removed",
  explanation: "It did not follow the rules for public pages on Sigo.",
};

export function shell(request: Request, state?: ShellState): Response {
  const origin = new URL(request.url).origin;
  const path = state ? `/e/${state.slug}` : "/";
  const { copy, projection, report, result } = state ?? {};
  const message = state?.removed ? removed : off;
  const contentPath = copy && `${path}/content/${copy.version}`;
  const content =
    contentPath && projection ? `${contentPath}?projection=${projection}` : contentPath;
  const title = copy ? escape(copy.title) : message.title;
  const main = content
    ? `<main aria-label="Page content"><iframe title="Explainer content" src="${content}" sandbox="allow-scripts" referrerpolicy="no-referrer"></iframe></main>`
    : `<main class="off"><h1>${message.title}</h1><p>${message.explanation}</p></main>`;
  const trigger = projection
    ? `<a class="report-trigger" href="${path}?report=${projection}">Report</a>`
    : "";
  const footer = copy
    ? `<span>${copy.byline ? `By ${escape(copy.byline)}, ` : ""}${date.format(copy.publishedAt)}</span><span class="verify">Content is not verified by Sigo</span>${trigger}`
    : "";
  const panel = report ? reportPanel(path, projection, result) : "";
  const body = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex,nofollow,noarchive"><title>${title}</title>${copy ? `<meta property="og:title" content="${title}">` : ""}<style>${css}</style></head><body>${main}<footer aria-label="Sigo"><a href="https://sigo.sh/"><svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="2" width="10" height="12" rx="2"/><path d="M5.5 6h5M5.5 9h5"/></svg>Made with Sigo</a>${footer}</footer>${panel}</body></html>`;
  const hasForm = report && projection && result !== "accepted" && result !== "stale";
  const policy = hasForm
    ? basePolicy.replace("form-action 'none'", "form-action 'self'")
    : basePolicy;
  const response = respond(
    request,
    body,
    result ? reportStatuses[result] : copy ? 200 : 404,
    "text/html; charset=utf-8",
    `${policy}; style-src 'unsafe-inline'; frame-src ${contentPath ? `${origin}${contentPath}` : "'none'"}`,
  );
  // A same-origin POST needs its Origin header. The report sheet still sends no referrer to other hosts.
  if (hasForm) response.headers.set("Referrer-Policy", "same-origin");
  return response;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const match = route.exec(url.pathname);
    if (
      !match ||
      !z.uuid().safeParse(match[1]).success ||
      env.SIGO_PUBLIC_EXPLAINERS_ENABLED !== "true"
    )
      return shell(request);
    const [, slug, version] = match;
    if (!slug) return shell(request);
    const post = request.method === "POST" && !version;
    if (!post && request.method !== "GET" && request.method !== "HEAD")
      return respond(request, null, 405, "text/plain", basePolicy);
    try {
      const object = await env.EXPLAINER_PUBLIC_CONTENT.get(slug);
      const raw: unknown = await object?.json();
      const projection = publicReportProjectionSchema.safeParse(raw);
      if (
        removedPublicProjectionSchema.safeParse(raw).success ||
        (projection.success &&
          (await env.EXPLAINER_PUBLIC_CONTENT.get(publicRemovalKey(projection.data.removalKey))))
      )
        return shell(request, { slug, removed: true });
      if (!projection.success || (version && Number(version) !== projection.data.version))
        return shell(request);
      const copy = projection.data;
      if (version) {
        const expected = url.searchParams.get("projection");
        if (expected && expected !== copy.projection) return shell(request);
        return respond(request, copy.html, 200, "text/html; charset=utf-8", contentPolicy);
      }
      const state = { slug, copy, projection: copy.projection };
      if (post) {
        const result = await submitReport(
          request,
          slug,
          state.projection,
          env.EXPLAINER_REPORT_INTAKE,
        );
        if (await env.EXPLAINER_PUBLIC_CONTENT.get(publicRemovalKey(projection.data.removalKey)))
          return shell(request, { slug, removed: true });
        return shell(request, { ...state, report: true, result });
      }
      const report = url.searchParams.get("report");
      if (report === state.projection) return shell(request, { ...state, report: true });
      if (report !== null) return shell(request, { ...state, report: true, result: "stale" });
      return shell(request, state);
    } catch {
      return respond(request, null, 503, "text/plain", basePolicy);
    }
  },
};
