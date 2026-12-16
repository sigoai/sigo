import { FONT_SANS, tokenColor } from "@sigo/design-tokens";
import { EXPLAINER_READER_HASH } from "@sigo/explainers/contract";
import { z } from "zod";

interface Env {
  EXPLAINER_PUBLIC_CONTENT: Pick<R2Bucket, "get">;
  SIGO_PUBLIC_EXPLAINERS_ENABLED?: string;
}

const copySchema = z.object({
  title: z.string(),
  html: z.string(),
  version: z.number().int().positive(),
  publishedAt: z.number(),
  byline: z.string().nullable(),
  thumbnail: z.base64().optional(),
});
type PublicCopy = z.infer<typeof copySchema>;

const date = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" });
const route = /^\/e\/([a-f0-9-]{36})(?:\/(content|thumbnail)\/([1-9]\d*))?$/;
const colorNames = ["surface-canvas", "surface-card", "line-hair", "fg", "fg-muted"] as const;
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
  :root { color-scheme: light dark; ${colors("web-light")} }
  @media (prefers-color-scheme: dark) { :root { ${colors("web-dark")} } }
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

function shell(request: Request, slug?: string, copy?: PublicCopy): Response {
  const origin = new URL(request.url).origin;
  const content = copy && slug && `/e/${slug}/content/${copy.version}`;
  const title = copy ? escape(copy.title) : "This link is turned off";
  const thumbnail =
    copy?.thumbnail && slug ? `${origin}/e/${slug}/thumbnail/${copy.version}` : undefined;
  const body = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex,nofollow,noarchive"><title>${title}</title>${copy ? `<meta property="og:title" content="${title}">` : ""}${thumbnail ? `<meta property="og:image" content="${escape(thumbnail)}">` : ""}<style>${css}</style></head><body>${content ? `<main aria-label="Page content"><iframe title="Explainer content" src="${content}" sandbox="allow-scripts" referrerpolicy="no-referrer"></iframe></main>` : '<main class="off"><h1>This link is turned off</h1><p>Ask the person who sent it to you for a new one.</p></main>'}<footer aria-label="Sigo"><a href="https://sigo.sh/"><svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="2" width="10" height="12" rx="2"/><path d="M5.5 6h5M5.5 9h5"/></svg>Made with Sigo</a>${copy ? `<span>${copy.byline ? `By ${escape(copy.byline)}, ` : ""}${date.format(copy.publishedAt)}</span><span class="verify">Content is not verified by Sigo</span>` : ""}</footer></body></html>`;
  return respond(
    request,
    body,
    copy ? 200 : 404,
    "text/html; charset=utf-8",
    `${basePolicy}; style-src 'unsafe-inline'; frame-src ${content ? `${origin}${content}` : "'none'"}`,
  );
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method !== "GET" && request.method !== "HEAD")
      return respond(request, null, 405, "text/plain", basePolicy);
    const match = route.exec(new URL(request.url).pathname);
    if (
      !match ||
      !z.uuid().safeParse(match[1]).success ||
      env.SIGO_PUBLIC_EXPLAINERS_ENABLED !== "true"
    )
      return shell(request);
    const [, slug, resource, version] = match;
    if (!slug) return shell(request);
    try {
      const object = await env.EXPLAINER_PUBLIC_CONTENT.get(slug);
      const parsed = copySchema.safeParse(await object?.json());
      if (!parsed.success || (resource && Number(version) !== parsed.data.version))
        return shell(request);
      const copy = parsed.data;
      if (resource === "content")
        return respond(request, copy.html, 200, "text/html; charset=utf-8", contentPolicy);
      if (resource === "thumbnail")
        return copy.thumbnail
          ? respond(
              request,
              Uint8Array.from(atob(copy.thumbnail), (character) => character.charCodeAt(0)),
              200,
              "image/png",
              basePolicy,
            )
          : shell(request);
      return shell(request, slug, copy);
    } catch {
      return respond(request, null, 503, "text/plain", basePolicy);
    }
  },
};
