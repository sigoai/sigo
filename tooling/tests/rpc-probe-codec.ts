import * as protocol from "../../packages/daemon-protocol/src/index.ts";
import {
  BotsService,
  createProto,
  decodeProto,
  decodeResponseFrame,
  encodeMessageFrame,
  encodeTrailerFrame,
  StatusCode,
  type ProtoMethodSpec,
} from "../../packages/daemon-protocol/src/index.ts";

// Readable form of the typed RPCs that api-probe.ts sees as raw frames. Requests are named by their
// method path, and messages read like the product's own values: a oneof becomes `{ kind, ... }`.

type MessageDescriptor = ProtoMethodSpec["input"]["desc"];

/** Unary methods, plus the Bot event stream, whose opening request and first event specs hold. */
const probedMethods = new Map<string, ProtoMethodSpec>();
for (const service of Object.values(protocol)) {
  if (typeof service !== "object" || service === null || !("method" in service)) continue;
  for (const method of Object.values(service.method) as ProtoMethodSpec[])
    if (method.methodKind === "unary" || method.path === BotsService.method.streamBots.path)
      probedMethods.set(method.path, method);
}

/** Every method path the probe reads; it leaves other streams alone. */
export const probedMethodPaths: readonly string[] = [...probedMethods.keys()];

function kebab(name: string): string {
  return name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
}

/** Product values say `null` where these optional fields are absent. */
const NULL_WHEN_ABSENT: ReadonlySet<string> = new Set([
  "sigo.layout.v1.CreateTerminalIntent.worktree",
  "sigo.layout.v1.TabCurrentDirectoryPlacement.terminal",
  "sigo.layout.v1.SplitCurrentDirectoryPlacement.terminal",
]);

function readMessage(desc: MessageDescriptor, message: object): Record<string, unknown> {
  const values = new Map<string, unknown>(Object.entries(message));
  const result: Record<string, unknown> = {};
  for (const field of desc.fields) {
    const choice = field.oneof && values.get(field.oneof.localName);
    if (field.oneof) {
      if (!choice || typeof choice !== "object" || !("case" in choice) || !("value" in choice))
        continue;
      if (choice.case !== field.localName) continue;
      const chosen = {
        kind: kebab(field.localName),
        ...(field.fieldKind === "message" && readMessage(field.message, Object(choice.value))),
      };
      if (field.oneof.localName === "kind") Object.assign(result, chosen);
      else result[field.oneof.localName] = chosen;
      continue;
    }
    const value = values.get(field.localName);
    if (value === undefined) {
      if (NULL_WHEN_ABSENT.has(`${desc.typeName}.${field.localName}`))
        result[field.localName] = null;
    } else if (field.fieldKind === "enum") {
      const name = field.enum.values.find(({ number }) => number === value)?.localName;
      if (name && name !== "UNSPECIFIED") result[field.localName] = name.toLowerCase();
    } else if (field.fieldKind === "message") {
      result[field.localName] = readMessage(field.message, Object(value));
    } else if (field.fieldKind === "list" && field.listKind === "message" && Array.isArray(value)) {
      result[field.localName] = value.map((item) => readMessage(field.message, Object(item)));
    } else {
      result[field.localName] = value;
    }
  }
  return result;
}

/** The request message of a probed call. */
export function readRpcRequest(path: string, bytes: readonly number[]): unknown {
  const method = probedMethods.get(path);
  if (!method) throw new Error(`Unknown RPC ${path}.`);
  return readMessage(method.input.desc, decodeProto(method.input, Uint8Array.from(bytes)));
}

const HTTP_STATUS: ReadonlyMap<StatusCode, number> = new Map([
  [StatusCode.OK, 200],
  [StatusCode.INVALID_ARGUMENT, 400],
  [StatusCode.UNAUTHENTICATED, 401],
  [StatusCode.PERMISSION_DENIED, 403],
  [StatusCode.NOT_FOUND, 404],
  [StatusCode.FAILED_PRECONDITION, 409],
  [StatusCode.UNAVAILABLE, 503],
  [StatusCode.DEADLINE_EXCEEDED, 504],
]);

/** Outcome of the first response frame on the HTTP scale that specs assert. */
export function readRpcStatus(path: string, bytes: readonly number[]): number {
  const method = probedMethods.get(path);
  if (!method) throw new Error(`Unknown RPC ${path}.`);
  const frame = decodeResponseFrame(method.output, Uint8Array.from(bytes));
  if (frame.kind === "trailer") return HTTP_STATUS.get(frame.trailer.status) ?? 500;
  const { result } = readMessage(method.output.desc, frame.value) as { result?: { kind?: string } };
  if (result?.kind === "conflict") return 409;
  return result?.kind === "rejected" ? 400 : 200;
}

/** Frames that answer a call the way the Host daemon does: a message and its trailer, or a refusal. */
export function encodeRpcReply(path: string, httpStatus: number, value: object): number[][] {
  if (httpStatus === 200) {
    const method = probedMethods.get(path);
    if (!method) throw new Error(`Unknown RPC ${path}.`);
    return [
      Array.from(encodeMessageFrame(method.output, createProto(method.output, value))),
      Array.from(encodeTrailerFrame({ status: StatusCode.OK })),
    ];
  }
  const fields = new Map<string, unknown>(Object.entries(value));
  const code = String(fields.get("error") ?? fields.get("code") ?? "");
  const status = [...HTTP_STATUS].find(([, value]) => value === httpStatus)?.[0];
  if (status === undefined) throw new Error(`No RPC status matches HTTP ${httpStatus}.`);
  const frame = encodeTrailerFrame({ status, domainCode: code, message: code });
  return [Array.from(frame)];
}
