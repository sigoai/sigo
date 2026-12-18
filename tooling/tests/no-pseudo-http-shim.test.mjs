import { resolve } from "node:path";

import { describe, expect, test } from "vitest";

import {
  pseudoHttpShimIdentifierReason,
  pseudoHttpShimImportSpecifierReason,
  pseudoHttpShimStringReason,
} from "../no-pseudo-http-shim-rule.mjs";

const root = "/repo";
const prod = (path) => resolve(root, path);

describe("sigo/no-pseudo-http-shim identifier guard", () => {
  test.each([
    ["contexts/bots/src/client/bots.ts", "callProtoBotsRoute"],
    ["contexts/access/src/client/access.ts", "callProtoAccessRoute"],
    ["contexts/layout/src/client/layout.ts", "callProtoRoute"],
    ["contexts/files/src/client/files.ts", "createProtoChannelRequestHandler"],
    ["contexts/terminals/src/client/inbox.ts", "openProtoInboxChannelRequest"],
    ["contexts/relay/src/channel-manager.ts", "openProtoRequest"],
    ["contexts/relay/src/channel-manager.ts", "openProtoStream"],
    ["contexts/relay/src/channel-manager.ts", "openRequest"],
    ["contexts/relay/src/channel-manager.ts", "openUpgrade"],
    ["apps/web/src/features/environment/channel-worker-host.ts", "createWebProtoChannelHandlers"],
    ["apps/web/src/features/explainers/source.ts", "openSourceComparisonChannelRequest"],
    ["apps/web/src/features/explainers/consent.ts", "openPublicationConsentRequest"],
    ["apps/mobile/src/files-channel.ts", "createFilesChannelClient"],
    ["apps/mobile/src/files-channel.ts", "FILES_CHANNEL_PATH"],
    ["contexts/conversations/src/client/channel.ts", "openProtoConversationsTransport"],
    ["apps/mobile/src/environment/connection.ts", "RpcEnvironmentConnection"],
    ["apps/mobile/src/environment/relay.ts", "protoMobileHandlers"],
    ["contexts/relay/src/channel-manager.ts", "CHANNEL_PING_PATH"],
    ["contexts/relay/src/channel-manager.ts", "openChannelStream"],
    ["contexts/relay/src/channel-manager.ts", "readChannelStream"],
    ["contexts/terminals/src/inbox.ts", "INBOX_SUBSCRIPTION_PATH"],
    ["apps/mobile/src/environment/relay.ts", "redeemMobileTicket"],
    ["apps/web/src/features/settings/peers.ts", "RemoteComputerService"],
    ["apps/web/src/features/settings/peers.ts", "RemoteComputerTargetService"],
    ["apps/web/src/features/bots/errors.ts", "BOT_NOT_FOUND_DOMAIN_CODE"],
    ["packages/daemon-protocol/src/errors.ts", "ACCESS_REVOKED_DOMAIN_CODE"],
  ])("rejects retired pseudo-HTTP shim identifier %s -> %s", (file, name) => {
    const reason = pseudoHttpShimIdentifierReason(root, prod(file), name);
    expect(reason).toContain("ADR-0084");
  });

  test.each([
    ["contexts/relay/src/channel-manager.ts", "openRawStream"],
    ["contexts/terminals/src/client/terminal-records.ts", "openProtoTerminalRecordsStream"],
    ["apps/web/src/features/environment/channel-worker-bridge.ts", "protoSession"],
    ["apps/web/src/features/explainers/source-comparison-rpc.ts", "compareExplainerSources"],
    ["apps/mobile/src/environment/relay-target.ts", "guardedRpc"],
    ["apps/web/src/features/settings/computer-service.ts", "ComputerService"],
    ["packages/daemon-protocol/src/errors.ts", "DOMAIN_CODES"],
  ])("allows typed RPC and raw-stream identifier %s -> %s", (file, name) => {
    expect(pseudoHttpShimIdentifierReason(root, prod(file), name)).toBeNull();
  });

  test.each([
    ["tooling/tests/proto-backend/layout.ts", "callProtoLayoutHttpRoute"],
    ["contexts/relay/src/channel-manager.test.ts", "openProtoRequest"],
    ["apps/web/src/features/environment/channel-worker-host.test.ts", "openRequest"],
    ["tooling/tests/no-pseudo-http-shim.test.mjs", "openProtoStream"],
  ])("exempts test files and test harnesses: %s -> %s", (file, name) => {
    expect(pseudoHttpShimIdentifierReason(root, prod(file), name)).toBeNull();
  });
});

describe("sigo/no-pseudo-http-shim string and import guard", () => {
  test.each([
    [
      "apps/web/src/features/explainers/use-source-comparison.ts",
      "/api/explainers/compare-sources",
    ],
    [
      "apps/web/src/features/explainers/use-source-comparison.ts",
      "/api/explainers/read-source-diff",
    ],
    [
      "apps/web/src/features/explainers/explainer-publication-consent.tsx",
      "/api/explainers/publication-consent",
    ],
    [
      "apps/web/src/features/explainers/explainer-publication-consent.tsx",
      "/api/explainers/publication-consent/decide",
    ],
    [
      "apps/web/src/features/explainers/explainer-follow-up-requests.ts",
      "/api/explainers/authorize-follow-up",
    ],
    [
      "apps/web/src/features/explainers/use-follow-up-responder-probe.ts",
      "/api/explainers/probe-follow-up-responder",
    ],
    ["apps/mobile/src/files-channel.ts", "/api/files/channel"],
    ["apps/web/src/features/environment/channel-worker-host.ts", "./channel-worker-proto.ts"],
    ["contexts/relay/src/channel-manager.ts", "/api/channel/ping"],
    ["contexts/terminals/src/client/proto-inbox-topics.ts", "/api/channel/topics/inbox"],
    ["contexts/terminals/src/inbox.ts", "/api/inbox/stream"],
    ["apps/desktop/src/daemon.ts", "/sigo.terminal.v1.TerminalService/SendInput"],
    ["apps/desktop/src/daemon.ts", "sigo.terminal.v1"],
    ["apps/web/src/features/settings/peers.ts", "/sigo.environment.v1.ComputerService/Status"],
    ["apps/web/src/features/settings/peers.ts", "sigo.environment.v1.ComputerService"],
    ["apps/web/src/features/settings/peers.ts", "RemoteComputerService"],
    ["contexts/relay/src/channel-client.ts", "./channel-stream.ts"],
  ])("rejects retired pseudo-HTTP route or shim import %s -> %s", (file, text) => {
    const reason = pseudoHttpShimStringReason(root, prod(file), text);
    expect(reason).toContain("ADR-0084");
  });

  test.each([
    ["apps/web/src/features/environment/local-session.ts", "/api/local/session"],
    ["contexts/relay/src/channel-protocol.ts", "/api/channel/local"],
    ["contexts/accounts/src/contract.ts", "/api/auth"],
    ["apps/server/src/index.ts", "/v1/workspaces"],
    ["apps/web/src/features/bots/preview.ts", "/preview/123"],
    ["apps/desktop/src/daemon.ts", "/sigo.terminals.v1.TerminalService/SendInput"],
    ["apps/desktop/src/daemon.ts", "sigo.terminals.v1"],
    ["contexts/relay/src/channel-ping.ts", "/sigo.environment.v1.EnvironmentService/Ping"],
    [
      "apps/web/src/features/environment/channel-worker-host.ts",
      "./channel-worker-proto-stream.ts",
    ],
    ["tooling/tests/proto-backend/test-paths.ts", "/api/explainers/authorize-follow-up"],
  ])("allows real HTTP boundaries and test paths: %s -> %s", (file, text) => {
    expect(pseudoHttpShimStringReason(root, prod(file), text)).toBeNull();
  });
});

describe("sigo/no-pseudo-http-shim proto import specifier guard", () => {
  test.each([
    ["apps/web/src/features/settings/peers.ts", "@sigo/daemon-protocol", "ComputerService"],
    [
      "contexts/environment/src/client/environment.ts",
      "@sigo/daemon-protocol",
      "RemoteComputerService",
    ],
    [
      "contexts/environment/src/client/environment.ts",
      "./gen/sigo/environment/v1/computer_pb.js",
      "ComputerService",
    ],
  ])("rejects retired proto service import %s from %s (%s)", (file, source, imported) => {
    const reason = pseudoHttpShimImportSpecifierReason(root, prod(file), source, imported);
    expect(reason).toContain("ADR-0084");
  });

  test.each([
    [
      "apps/web/src/features/settings/desktop-computer-status.tsx",
      "./computer-service.ts",
      "ComputerService",
    ],
    ["apps/web/src/features/settings/peers.ts", "@sigo/daemon-protocol", "EnvironmentService"],
    ["apps/web/src/features/settings/peers.ts", "@sigo/daemon-protocol", "PeerEnvironmentService"],
    ["tooling/tests/proto-backend/access.ts", "@sigo/daemon-protocol", "ComputerService"],
  ])(
    "allows non-proto ComputerService types and active proto services: %s from %s (%s)",
    (file, source, imported) => {
      expect(pseudoHttpShimImportSpecifierReason(root, prod(file), source, imported)).toBeNull();
    },
  );
});
