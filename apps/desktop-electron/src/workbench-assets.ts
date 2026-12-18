import { readFile, realpath, stat } from "node:fs/promises";
import { extname, join, sep } from "node:path";

import { workbenchHeaders } from "./workbench-headers.ts";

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
const LOCAL_ENVIRONMENT_META = "sigo-local-environment";
const LOCAL_SERVICE_META = "sigo-local-service";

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
      // Invalid percent-encoding: reject as a traversal attempt.
      return undefined;
    }
    if (segment === "." || segment === ".." || /[/\\\0]/.test(segment)) return undefined;
    segments.push(segment);
  }
  return segments;
}

function markLocalEnvironment(html: string, environmentId: string, serviceOrigin?: string): string {
  let meta = `<meta name="${LOCAL_ENVIRONMENT_META}" content="${environmentId}">`;
  if (serviceOrigin && /^https?:\/\//.test(serviceOrigin))
    meta += `<meta name="${LOCAL_SERVICE_META}" content="${serviceOrigin}">`;
  return html.includes("</head>") ? html.replace("</head>", `${meta}</head>`) : meta + html;
}

export interface WorkbenchAssetsOptions {
  /** Relay origin from the Account Service's discovery document: page CSP allows its WebSocket (SIGO-167, ADR-0040). */
  relay?: URL;
  /** Active Account Service origin: page CSP allows its HTTP and WebSocket origins for Workspace sync & CollabRoom (ADR-0059, ADR-0060). */
  service?: URL;
  /**
   * Local environment id: written into the SPA shell's local environment marker, matching the
   * Host daemon-hosted local page (ADR-0014), so Web knows a local Environment is connected without
   * reading from a Host API.
   */
  environmentId?: string;
}

/** Static assets for the desktop workbench (ADR-0011): protocol handler serves files directly from the web build output without going through a local listener. */
export class WorkbenchAssets {
  readonly #root: Promise<string>;
  readonly #headers: Readonly<Record<string, string>>;
  readonly #environmentId: string | undefined;
  readonly #serviceOrigin: string | undefined;

  constructor(directory: string, options: WorkbenchAssetsOptions = {}) {
    const { relay, service, environmentId } = options;
    this.#headers = workbenchHeaders(relay, service);
    this.#environmentId = environmentId;
    this.#serviceOrigin = service?.origin;
    this.#root = realpath(directory);
    this.#root.catch(() => undefined);
  }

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
      console.error(error);
      return this.#empty(500);
    }
  }

  #empty(status: number) {
    return new Response(null, { status, headers: this.#headers });
  }

  async #respond(file: string, shell: boolean) {
    const body =
      shell && this.#environmentId !== undefined
        ? new TextEncoder().encode(
            markLocalEnvironment(
              await readFile(file, "utf8"),
              this.#environmentId,
              this.#serviceOrigin,
            ),
          )
        : new Uint8Array(await readFile(file));
    return new Response(body, {
      status: 200,
      headers: {
        ...this.#headers,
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
