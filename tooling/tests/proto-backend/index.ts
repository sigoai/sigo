import { registerProtoBotRoutes } from "./bots.ts";
import { registerProtoCoreOwnerRoutes } from "./core-owner.ts";
import { registerProtoLayoutRoutes } from "./layout.ts";
import { registerProtoLocalOwnerRoutes } from "./local-owner.ts";
import { defaultProtoBackendRegistry } from "./registry.ts";

registerProtoBotRoutes(defaultProtoBackendRegistry);
registerProtoCoreOwnerRoutes(defaultProtoBackendRegistry);
registerProtoLayoutRoutes(defaultProtoBackendRegistry);
registerProtoLocalOwnerRoutes(defaultProtoBackendRegistry);

export { registerProtoBotRoutes } from "./bots.ts";
export { registerProtoCoreOwnerRoutes } from "./core-owner.ts";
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
  attachUnixSocketCarrier,
  createUnixSocketCarrier,
  type UnixSocketCarrierOptions,
} from "./unix-socket-carrier.ts";
