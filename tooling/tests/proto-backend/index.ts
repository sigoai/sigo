import { registerProtoAccessRoutes } from "./access.ts";
import { registerProtoBotRoutes } from "./bots.ts";
import { registerProtoCoreOwnerRoutes } from "./core-owner.ts";
import { registerProtoLayoutRoutes } from "./layout.ts";
import { registerProtoLocalOwnerRoutes } from "./local-owner.ts";
import { registerProtoModelAccessRoutes } from "./model-access.ts";
import { defaultProtoBackendRegistry } from "./registry.ts";
import { registerProtoTerminalDirectoryRoutes } from "./terminal-directory.ts";

registerProtoAccessRoutes(defaultProtoBackendRegistry);
registerProtoBotRoutes(defaultProtoBackendRegistry);
registerProtoCoreOwnerRoutes(defaultProtoBackendRegistry);
registerProtoLayoutRoutes(defaultProtoBackendRegistry);
registerProtoLocalOwnerRoutes(defaultProtoBackendRegistry);
registerProtoModelAccessRoutes(defaultProtoBackendRegistry);
registerProtoTerminalDirectoryRoutes(defaultProtoBackendRegistry);

export { protoEnvironmentFetch, registerProtoAccessRoutes } from "./access.ts";
export { registerProtoBotRoutes } from "./bots.ts";
export { registerProtoCoreOwnerRoutes } from "./core-owner.ts";
export { registerProtoModelAccessRoutes } from "./model-access.ts";
export {
  callProtoLayoutHttpRoute,
  registerProtoLayoutRoutes,
  streamProtoLayoutWatchAsNdjsonResponse,
} from "./layout.ts";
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
