import { readFile, realpath, stat } from "node:fs/promises";
import { extname, join, sep } from "node:path";

// Read-only hosting of Web assets: shared by the Desktop Local workbench protocol (ADR-0011) and Host daemon (ADR-0014).
// Extensionless page paths with no matching file fall back to the SPA shell `index.html` for client-side routing;
// missing files with extensions (scripts, styles, fonts, etc.) return 404 rather than serving HTML.

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  ".css": "text/css; charset=utf-8",
  ".gif": "image/gif",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
  ".wasm": "application/wasm",
  ".webmanifest": "application/manifest+json",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

const SHELL = "index.html";

/**
 * Splits a URL pathname into relative segments within the asset directory. Rejects segments that still
 * contain separators, NUL, or `.`/`..` after percent-decoding: WHATWG URL already normalizes literal and
 * `%2e` dot segments, so any remainder indicates encoded-separator traversal attempts.
 * Empty segments are allowed only at the start and end (`/`, `/a/`); interior empty segments such as
 * `//api/x` or `/a//b` are not asset paths and are rejected.
 */
function readSegments(pathname: string): string[] | undefined {
  const segments: string[] = [];
  const raws = pathname.split("/");
  for (const [index, raw] of raws.entries()) {
    if (!raw) {
      if (index === 0 || index === raws.length - 1) continue;
      return undefined;
    }
    let segment: string;
    try {
      segment = decodeURIComponent(raw);
    } catch {
      // Invalid percent-encoding: not a valid asset filename; reject as a traversal attempt.
      return undefined;
    }
    if (segment === "." || segment === ".." || /[/\\\0]/.test(segment)) return undefined;
    segments.push(segment);
  }
  return segments;
}

export interface WebAssetsOptions {
  /** Security headers included on every response (CSP, etc.). */
  headers: Readonly<Record<string, string>>;
  /** Transform the SPA shell before serving (e.g. injecting the local environment marker for the Local workbench). */
  transformShell?: (html: string) => string;
}

/** Read-only hosting for the Web asset directory: serves regular files inside it and falls back to the SPA shell for routes. */
export class WebAssets {
  readonly #root: Promise<string>;
  readonly #options: WebAssetsOptions;

  constructor(directory: string, options: WebAssetsOptions) {
    this.#options = options;
    // Resolve the real path upfront and compare against it later so symlinks outside the directory cannot be read.
    this.#root = realpath(directory);
    // Avoid unhandled rejection at startup if the asset directory is missing; each serve awaits this promise and reports 500.
    this.#root.catch(() => undefined);
  }

  /**
   * Serves GET requests for page paths: existing files are returned as-is; extensionless paths fall back to
   * the SPA shell; missing files with extensions and traversal attempts return 404; missing asset directory
   * or unreadable shell returns 500. All responses carry security headers.
   */
  async serve(pathname: string): Promise<Response> {
    const segments = readSegments(pathname);
    if (!segments) return this.#empty(404);
    try {
      const root = await this.#root;
      const file = segments.length ? await this.#locate(root, segments) : undefined;
      const shell = join(root, SHELL);
      if (file) return await this.#respond(file, file === shell);
      if (extname(segments.at(-1) ?? "")) return this.#empty(404);
      return await this.#respond(shell, true);
    } catch (error: unknown) {
      // Asset directory missing or file unreadable (incomplete build): log in main process, return status code only to renderer.
      console.error(error);
      return this.#empty(500);
    }
  }

  #empty(status: number) {
    return new Response(null, { status, headers: this.#options.headers });
  }

  async #respond(file: string, shell: boolean) {
    const { transformShell } = this.#options;
    const body =
      shell && transformShell
        ? new TextEncoder().encode(transformShell(await readFile(file, "utf8")))
        : new Uint8Array(await readFile(file));
    return new Response(body, {
      status: 200,
      headers: {
        ...this.#options.headers,
        "Content-Type": CONTENT_TYPES[extname(file).toLowerCase()] ?? "application/octet-stream",
      },
    });
  }

  async #locate(root: string, segments: readonly string[]) {
    try {
      const file = await realpath(join(root, ...segments));
      if (!file.startsWith(root + sep)) return undefined;
      return (await stat(file)).isFile() ? file : undefined;
    } catch {
      // Missing or unreadable: let the caller handle it as a page route or missing file.
      return undefined;
    }
  }
}

/**
 * Injects the local environment marker into the Local workbench SPA shell (ADR-0014): Web uses this to detect
 * a local environment connection and route the local computer over same-origin `/api`. Served by both Host daemon-hosted
 * local pages and the Desktop Local workbench protocol; the local environment ID is never exposed via the Host API.
 */
export const LOCAL_ENVIRONMENT_META = "sigo-local-environment";
/** The Sigo Service (Account and Relay) used by this computer: default for signing in and opening other computers via Relay. */
export const LOCAL_SERVICE_META = "sigo-local-service";

/** `service` is a normalized origin (`URL.origin`) without quotes or angle brackets, safe for direct attribute interpolation. */
export function markLocalEnvironment(html: string, environmentId: string, service?: URL): string {
  let meta = `<meta name="${LOCAL_ENVIRONMENT_META}" content="${environmentId}">`;
  if (service) meta += `<meta name="${LOCAL_SERVICE_META}" content="${service.origin}">`;
  return html.includes("</head>") ? html.replace("</head>", `${meta}</head>`) : meta + html;
}
