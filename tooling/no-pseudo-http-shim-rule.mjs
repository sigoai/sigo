// no-pseudo-http-shim (ADR-0084, SIGO-1004): blocks re-introduction of deleted pseudo-HTTP `/api/*`
// dispatch shims, string-path translators, and fake-HTTP ChannelManager request wrappers in
// production code (`apps/`, `contexts/`, `packages/`). Real HTTP boundaries (Cloud API `/v1/*`,
// `/api/auth`, loopback `/api/local/session`, `/api/channel/local`, `/preview/*`) remain allowed.
// Phase B tickets (SIGO-1006/1007) can append retired proto/channel names to the lists below.
// Unit tests live in tooling/tests/no-pseudo-http-shim.test.mjs.
import { relative, sep } from "node:path";

const TEST_PATH =
  /(?:\.test\.[^/]+$|\.spec\.[^/]+$|\.test-support\.[^/]+$|(?:^|\/)(?:test|tests|testing)(?:\/|$)|(?:^|\/)vitest\.config\.)/;

function repoPath(root, file) {
  return relative(root, file).split(sep).join("/");
}

function isProduction(path) {
  return (
    /^(?:apps|contexts|packages)\//.test(path) &&
    !/(?:^|\/)scripts\//.test(path) &&
    !path.startsWith("packages/daemon-protocol/src/gen/") &&
    !TEST_PATH.test(path)
  );
}

/** Exact identifier names removed with the pseudo-HTTP `/api/*` dispatch layer (ADR-0084). */
const BANNED_IDENTIFIERS = new Set([
  "createProtoChannelRequestHandler",
  "openProtoRequest",
  "openProtoStream",
  "createWebProtoChannelHandlers",
  "openSourceComparisonChannelRequest",
  "openPublicationConsentRequest",
  "createFilesChannelClient",
  "FILES_CHANNEL_PATH",
  "openProtoConversationsTransport",
  "RpcEnvironmentConnection",
  "protoMobileHandlers",
  "openRequest",
  "openUpgrade",
  "CHANNEL_PING_PATH",
  "INBOX_SUBSCRIPTION_PATH",
  "INBOX_DISPLAY_SUBSCRIPTION_PATH",
  "openChannelStream",
  "readChannelStream",
  "requestChannelSession",
  "RemoteComputerService",
  "RemoteComputerTargetService",
  "redeemMobileTicket",
  "redeemAddDeviceTicket",
  "issueAddDeviceTicket",
  "getAddDeviceTicketStatus",
  "cancelAddDeviceTicket",
]);

/** Identifier patterns removed with the pseudo-HTTP `/api/*` translation layer (ADR-0084). */
const BANNED_IDENTIFIER_PATTERNS = [
  /^callProto[A-Za-z0-9]*Route$/,
  /^openProto[A-Za-z0-9]*ChannelRequest$/,
  /^[A-Z0-9_]+_DOMAIN_CODE$/,
];

/** Retired pseudo-HTTP route strings and shim module specifiers (ADR-0084). */
const BANNED_STRING_PATTERNS = [
  /\/api\/explainers\/(?:compare-sources|read-source-diff|publication-consent(?:\/decide)?|authorize-follow-up|probe-follow-up-responder)\b/,
  /\/api\/files\/channel\b/,
  /\/api\/channel\/ping\b/,
  /\/api\/channel\/topics\/inbox\b/,
  /\/api\/inbox\/stream\b/,
  /\bsigo\.terminal\.v1\b/,
  /\bsigo\.environment\.v1\.(?:ComputerService|RemoteComputerService|RemoteComputerTargetService)\b/,
  /\bRemoteComputer(?:Target)?Service\b/,
  /(?:^|\/)channel-worker-proto(?:\.ts)?$/,
  /(?:^|\/)channel-stream(?:\.ts)?$/,
];

/** Retired Protobuf service symbols banned when imported from protocol/generated modules. */
const BANNED_PROTO_IMPORT_SPECIFIERS = new Set([
  "ComputerService",
  "RemoteComputerService",
  "RemoteComputerTargetService",
]);

function isProtoModuleSource(source) {
  return (
    source === "@sigo/daemon-protocol" ||
    source.startsWith("@sigo/daemon-protocol/") ||
    /_pb(?:\.[cm]?[jt]s)?$/.test(source)
  );
}

/** Return a violation message when a production identifier re-introduces a deleted shim, or null. */
export function pseudoHttpShimIdentifierReason(root, file, name) {
  if (typeof name !== "string" || name.length === 0) return null;
  if (!isProduction(repoPath(root, file))) return null;
  if (
    BANNED_IDENTIFIERS.has(name) ||
    BANNED_IDENTIFIER_PATTERNS.some((pattern) => pattern.test(name))
  ) {
    return `\`${name}\` belongs to the retired pseudo-HTTP /api/* shim layer; call typed Protobuf RPC over DaemonRpcSession instead (ADR-0084).`;
  }
  return null;
}

/** Return a violation message when a production string/import re-introduces a retired shim, or null. */
export function pseudoHttpShimStringReason(root, file, text) {
  if (typeof text !== "string" || text.length === 0) return null;
  if (!isProduction(repoPath(root, file))) return null;
  if (BANNED_STRING_PATTERNS.some((pattern) => pattern.test(text))) {
    return `\`${text}\` belongs to the retired pseudo-HTTP /api/* shim layer; call typed Protobuf RPC over DaemonRpcSession instead (ADR-0084).`;
  }
  return null;
}

/** Return a violation message when a production import pulls a retired proto service symbol, or null. */
export function pseudoHttpShimImportSpecifierReason(root, file, source, importedName) {
  if (
    typeof source !== "string" ||
    typeof importedName !== "string" ||
    source.length === 0 ||
    importedName.length === 0
  ) {
    return null;
  }
  if (!isProduction(repoPath(root, file))) return null;
  if (isProtoModuleSource(source) && BANNED_PROTO_IMPORT_SPECIFIERS.has(importedName)) {
    return `\`${importedName}\` from \`${source}\` belongs to a retired Protobuf service; use the consolidated ADR-0084 service instead (ADR-0084).`;
  }
  return null;
}

export const noPseudoHttpShimRule = {
  meta: { schema: [], messages: { shim: "{{reason}}" } },
  create(context) {
    if (!isProduction(repoPath(context.cwd, context.filename))) return {};
    function checkName(node, name) {
      const reason = pseudoHttpShimIdentifierReason(context.cwd, context.filename, name);
      if (reason) context.report({ node, messageId: "shim", data: { reason } });
    }
    function checkText(node, text) {
      const reason = pseudoHttpShimStringReason(context.cwd, context.filename, text);
      if (reason) context.report({ node, messageId: "shim", data: { reason } });
    }
    function checkSource(node) {
      if (node && typeof node.value === "string") checkText(node, node.value);
    }
    function checkSpecifiers(node) {
      const source = node.source?.value;
      if (typeof source !== "string" || !Array.isArray(node.specifiers)) return;
      for (const spec of node.specifiers) {
        const imported = spec.imported ?? spec.local;
        const name = imported?.type === "Identifier" ? imported.name : imported?.value;
        const reason = pseudoHttpShimImportSpecifierReason(
          context.cwd,
          context.filename,
          source,
          name,
        );
        if (reason) context.report({ node: spec, messageId: "shim", data: { reason } });
      }
    }
    return {
      Identifier: (node) => checkName(node, node.name),
      PrivateIdentifier: (node) => checkName(node, node.name),
      ImportDeclaration(node) {
        checkSource(node.source);
        checkSpecifiers(node);
      },
      ExportNamedDeclaration(node) {
        checkSource(node.source);
        checkSpecifiers(node);
      },
      ExportAllDeclaration: (node) => checkSource(node.source),
      ImportExpression: (node) => checkSource(node.source),
      Literal(node) {
        if (node.regex || typeof node.value !== "string") return;
        checkText(node, node.value);
      },
      TemplateElement: (node) => checkText(node, node.value?.cooked),
    };
  },
};
