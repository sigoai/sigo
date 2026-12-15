import { registerProtoAccessRoutes } from "./access.ts";
import { registerProtoBotSnapshotRoutes } from "./bot-snapshots.ts";
import { registerProtoBotRoutes } from "./bots.ts";
import { registerProtoConnectorRoutes } from "./connectors.ts";
import { registerProtoConversationsChannel } from "./conversations.ts";
import { registerProtoCoreOwnerRoutes } from "./core-owner.ts";
import { registerProtoFilesChannels } from "./files.ts";
import { registerProtoInboxRoutes } from "./inbox.ts";
import { registerProtoLayoutRoutes } from "./layout.ts";
import { registerProtoLocalOwnerRoutes } from "./local-owner.ts";
import { registerProtoModelAccessRoutes } from "./model-access.ts";
import { registerProtoNotificationsRoutes } from "./notifications.ts";
import { defaultProtoBackendRegistry } from "./registry.ts";
import { registerProtoRoutineRoutes } from "./routines.ts";
import { registerProtoSkillRoutes } from "./skills.ts";
import { registerProtoTerminalDirectoryRoutes } from "./terminal-directory.ts";
import { registerProtoWorktreeRoutes } from "./worktree.ts";

registerProtoAccessRoutes(defaultProtoBackendRegistry);
registerProtoBotRoutes(defaultProtoBackendRegistry);
registerProtoBotSnapshotRoutes(defaultProtoBackendRegistry);
registerProtoConnectorRoutes(defaultProtoBackendRegistry);
registerProtoConversationsChannel(defaultProtoBackendRegistry);
registerProtoCoreOwnerRoutes(defaultProtoBackendRegistry);
registerProtoFilesChannels(defaultProtoBackendRegistry);
registerProtoInboxRoutes(defaultProtoBackendRegistry);
registerProtoLayoutRoutes(defaultProtoBackendRegistry);
registerProtoLocalOwnerRoutes(defaultProtoBackendRegistry);
registerProtoModelAccessRoutes(defaultProtoBackendRegistry);
registerProtoNotificationsRoutes(defaultProtoBackendRegistry);
registerProtoRoutineRoutes(defaultProtoBackendRegistry);
registerProtoSkillRoutes(defaultProtoBackendRegistry);
registerProtoTerminalDirectoryRoutes(defaultProtoBackendRegistry);
registerProtoWorktreeRoutes(defaultProtoBackendRegistry);

export { protoEnvironmentFetch, registerProtoAccessRoutes } from "./access.ts";
export { registerProtoBotSnapshotRoutes } from "./bot-snapshots.ts";
export { registerProtoBotRoutes } from "./bots.ts";
export { registerProtoConnectorRoutes } from "./connectors.ts";
export { registerProtoConversationsChannel } from "./conversations.ts";
export { registerProtoCoreOwnerRoutes } from "./core-owner.ts";
export { openProtoUnixFilesChannel, registerProtoFilesChannels } from "./files.ts";
export {
  callProtoInboxUnaryAsResponse,
  getProtoInboxAsResponse,
  markProtoInboxAsResponse,
  registerProtoInboxRoutes,
  streamProtoInboxAsNdjsonResponse,
  streamProtoInboxDisplayAsNdjsonResponse,
} from "./inbox.ts";
export {
  callProtoLayoutHttpRoute,
  registerProtoLayoutRoutes,
  streamProtoLayoutWatchAsNdjsonResponse,
} from "./layout.ts";
export { registerProtoModelAccessRoutes } from "./model-access.ts";
export {
  callProtoNotificationsAsResponse,
  isProtoNotificationsPath,
  registerProtoNotificationsRoutes,
} from "./notifications.ts";
export { registerProtoRoutineRoutes } from "./routines.ts";
export { registerProtoSkillRoutes } from "./skills.ts";
export { registerProtoWorktreeRoutes } from "./worktree.ts";
export {
  connectProtoLocalDaemon,
  DEFAULT_PROTO_PROTOCOL_VERSIONS,
  openProtoLocalRecordsChannel,
  TERMINAL_RECORDS_MUX_METHOD,
  type ConnectProtoLocalDaemonOptions,
  type ProtoHelloOptions,
  type ProtoLocalDaemonClient,
  type ProtoRecordsChannel,
} from "./local-client.ts";
export {
  connectProtoLoopbackDaemon,
  createNodeLoopbackChannelCarrier,
  redeemProtoLocalOwnerCookie,
  registerProtoLocalOwnerRoutes,
  streamProtoEnvironmentAsNdjsonResponse,
  type ProtoLoopbackDaemonClient,
} from "./local-owner.ts";
export { openProtoDeviceRecords, openProtoLoopbackRecordsChannel } from "./records.ts";
export {
  createProtoBackendRegistry,
  decodeProtoOwnerCookie,
  defaultProtoBackendRegistry,
  encodeProtoOwnerCookie,
  type ProtoBackendRegistry,
  type ProtoChannelOpener,
  type ProtoDeviceRequestHandler,
  type ProtoDeviceStreamHandler,
  type ProtoLocalOwnerContext,
  type ProtoLocalOwnerRouteHandler,
} from "./registry.ts";
export {
  isProtoTestBackend,
  ProtoBackendNotImplementedError,
  resolveTestDaemonProtocol,
  type TestDaemonProtocol,
} from "./switch.ts";
export {
  callProtoTerminalDirectoryHttpRoute,
  isProtoTerminalDirectoryPath,
  registerProtoTerminalDirectoryRoutes,
  streamProtoTerminalPreviewsAsNdjsonResponse,
} from "./terminal-directory.ts";
export {
  attachUnixSocketCarrier,
  createUnixSocketCarrier,
  type UnixSocketCarrierOptions,
} from "./unix-socket-carrier.ts";
