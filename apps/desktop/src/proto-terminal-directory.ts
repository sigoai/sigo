import {
  CONTROL_DENIED_DOMAIN_CODE,
  CORE_UNAVAILABLE_DOMAIN_CODE,
  INVALID_REQUEST_DOMAIN_CODE,
  isDaemonRpcError,
  OUTCOME_UNKNOWN_DOMAIN_CODE,
  OWNER_ONLY_DOMAIN_CODE,
  PREVIEW_UNAVAILABLE_DOMAIN_CODE,
  StatusCode,
  TERMINAL_UNAVAILABLE_DOMAIN_CODE,
  TerminalDirectoryService,
} from "@sigo/daemon-protocol";
import { decodeProtoEnvironmentDirectory } from "@sigo/environment/proto-hello";
import { EnvironmentUpdateRequired } from "@sigo/environment/protocol-session";
import {
  FINISHED_TERMINAL_SCREEN_PATH,
  MAX_SCREENSHOT_STAGE_BODY_BYTES,
  TERMINAL_PREVIEWS_PATH,
  TERMINAL_SCREENSHOT_STAGE_PATH,
  terminalDirectorySchema,
  terminalPreviewsRequestSchema,
  terminalReferenceSchema,
  terminalScreenshotStageSchema,
} from "@sigo/terminals/contract";

import type { DesktopUnixDaemonConnection } from "./unix-daemon-connection.ts";

const TERMINAL_DIRECTORY_PATH = "/api/terminals";
const TERMINAL_RERUN_PATH = "/api/terminal/rerun";
const MAX_LOCAL_API_BODY_BYTES = 4096;

export interface ProtoTerminalDirectoryRequest {
  readonly path: string;
  readonly body?: Uint8Array;
  readonly signal: AbortSignal;
}

function parseJsonBody(body: Uint8Array | undefined): { ok: true; value: unknown } | { ok: false } {
  if (!body || body.byteLength === 0) return { ok: true, value: {} };
  try {
    return { ok: true, value: JSON.parse(new TextDecoder().decode(body)) as unknown };
  } catch {
    return { ok: false };
  }
}

function mapTerminalDirectoryRpcError(error: unknown): Response | undefined {
  if (!isDaemonRpcError(error)) return undefined;
  const code = error.domainCode;
  if (code === OWNER_ONLY_DOMAIN_CODE) {
    return Response.json({ error: OWNER_ONLY_DOMAIN_CODE }, { status: 403 });
  }
  if (code === CONTROL_DENIED_DOMAIN_CODE || error.status === StatusCode.PERMISSION_DENIED) {
    return Response.json({ error: code || CONTROL_DENIED_DOMAIN_CODE }, { status: 403 });
  }
  if (code === INVALID_REQUEST_DOMAIN_CODE || error.status === StatusCode.INVALID_ARGUMENT) {
    return Response.json({ error: INVALID_REQUEST_DOMAIN_CODE }, { status: 400 });
  }
  if (code === TERMINAL_UNAVAILABLE_DOMAIN_CODE || error.status === StatusCode.NOT_FOUND) {
    return Response.json({ error: TERMINAL_UNAVAILABLE_DOMAIN_CODE }, { status: 404 });
  }
  if (code === OUTCOME_UNKNOWN_DOMAIN_CODE || error.status === StatusCode.DEADLINE_EXCEEDED) {
    return Response.json(
      { error: OUTCOME_UNKNOWN_DOMAIN_CODE, outcomeUnknown: true },
      { status: 504 },
    );
  }
  if (code === PREVIEW_UNAVAILABLE_DOMAIN_CODE) {
    return Response.json({ error: PREVIEW_UNAVAILABLE_DOMAIN_CODE }, { status: 503 });
  }
  if (code === CORE_UNAVAILABLE_DOMAIN_CODE || error.status === StatusCode.UNAVAILABLE) {
    return Response.json({ error: CORE_UNAVAILABLE_DOMAIN_CODE }, { status: 503 });
  }
  return undefined;
}

/**
 * Dispatches TerminalDirectoryService routes (`/api/terminals`, `/api/terminal/rerun`,
 * `/api/terminal/snapshot`, unary `/api/terminal/previews`, and owner-only
 * `/api/terminal/stage-screenshot`) onto Desktop's Unix socket mux (SIGO-842).
 */
export async function dispatchProtoTerminalDirectoryRoute(
  unix: DesktopUnixDaemonConnection,
  request: ProtoTerminalDirectoryRequest,
): Promise<Response | undefined> {
  const pathname = request.path.split("?", 1)[0] ?? request.path;
  const isScreenshot = pathname === TERMINAL_SCREENSHOT_STAGE_PATH;
  const isHandled =
    isScreenshot ||
    pathname === TERMINAL_DIRECTORY_PATH ||
    pathname === TERMINAL_RERUN_PATH ||
    pathname === FINISHED_TERMINAL_SCREEN_PATH ||
    pathname === TERMINAL_PREVIEWS_PATH;
  if (!isHandled) return undefined;

  const limit = isScreenshot ? MAX_SCREENSHOT_STAGE_BODY_BYTES : MAX_LOCAL_API_BODY_BYTES;
  if (request.body && request.body.byteLength > limit) {
    return Response.json({ error: "payload_too_large" }, { status: 413 });
  }

  const json = parseJsonBody(request.body);
  if (!json.ok) {
    return Response.json({ error: "invalid_request" }, { status: 400 });
  }

  try {
    if (pathname === TERMINAL_DIRECTORY_PATH) {
      const refresh =
        typeof json.value === "object" &&
        json.value !== null &&
        "refresh" in json.value &&
        json.value.refresh === true;
      const reply = await unix.unary(
        TerminalDirectoryService.method.listDirectory,
        { refresh },
        request.signal,
      );
      if (!reply.directory) {
        return Response.json({ error: CORE_UNAVAILABLE_DOMAIN_CODE }, { status: 503 });
      }
      const directory = terminalDirectorySchema.parse(
        decodeProtoEnvironmentDirectory(reply.directory),
      );
      return Response.json(directory, { status: 200 });
    }

    if (pathname === TERMINAL_RERUN_PATH) {
      const parsed = terminalReferenceSchema.safeParse(
        typeof json.value === "object" && json.value !== null && "reference" in json.value
          ? json.value.reference
          : undefined,
      );
      if (!parsed.success) {
        return Response.json({ error: "invalid_request" }, { status: 400 });
      }
      const reply = await unix.unary(
        TerminalDirectoryService.method.rerunTerminal,
        { reference: parsed.data },
        request.signal,
      );
      return Response.json({ address: reply.address }, { status: 200 });
    }

    if (pathname === FINISHED_TERMINAL_SCREEN_PATH) {
      const parsed = terminalReferenceSchema.safeParse(
        typeof json.value === "object" && json.value !== null && "reference" in json.value
          ? json.value.reference
          : undefined,
      );
      if (!parsed.success) {
        return Response.json({ error: "invalid_request" }, { status: 400 });
      }
      const reply = await unix.unary(
        TerminalDirectoryService.method.readFinishedScreen,
        { reference: parsed.data },
        request.signal,
      );
      return Response.json({ text: reply.text }, { status: 200 });
    }

    if (pathname === TERMINAL_PREVIEWS_PATH) {
      if (typeof json.value === "object" && json.value !== null && "subscription" in json.value) {
        return undefined;
      }
      const parsed = terminalPreviewsRequestSchema.safeParse(json.value);
      if (!parsed.success) {
        return Response.json({ error: "invalid_request" }, { status: 400 });
      }
      const reply = await unix.unary(
        TerminalDirectoryService.method.readTerminalPreviews,
        {
          references: parsed.data.references,
          ...(parsed.data.lines !== undefined && { lines: parsed.data.lines }),
        },
        request.signal,
      );
      return Response.json({ previews: { ...reply.previews } }, { status: 200 });
    }

    const parsed = terminalScreenshotStageSchema.safeParse(json.value);
    if (!parsed.success) {
      return Response.json({ error: "invalid_request" }, { status: 400 });
    }
    const data = Uint8Array.from(Buffer.from(parsed.data.base64, "base64"));
    const reply = await unix.unary(
      TerminalDirectoryService.method.stageScreenshot,
      {
        target: parsed.data.target,
        name: parsed.data.name,
        data,
      },
      request.signal,
    );
    return Response.json({ path: reply.path }, { status: 200 });
  } catch (error: unknown) {
    if (request.signal.aborted || error instanceof EnvironmentUpdateRequired) throw error;
    // Allow minimal mock daemons that only implement `EnvironmentService/Hello` to fall back to loopback.
    if (isDaemonRpcError(error) && error.status === StatusCode.UNIMPLEMENTED) return undefined;
    const mapped = mapTerminalDirectoryRpcError(error);
    if (mapped) return mapped;
    throw error;
  }
}
