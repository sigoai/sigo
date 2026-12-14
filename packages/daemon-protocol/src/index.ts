export { createProto, decodeProto, encodeProto } from "./codec.ts";
export {
  APPROVAL_REQUIRED_DOMAIN_CODE,
  DaemonRpcError,
  isDaemonRpcError,
  UPDATE_CLIENT_DOMAIN_CODE,
  UPDATE_DAEMON_DOMAIN_CODE,
} from "./errors.ts";
export {
  decodeOpenHeader,
  decodeResponseFrame,
  encodeMessageFrame,
  encodeOpenHeader,
  encodeTrailerFrame,
  FRAME_MESSAGE,
  FRAME_TRAILER,
  type DecodedResponseFrame,
} from "./framing.ts";
export {
  DaemonDescriptorSchema,
  DegradedCapabilityCode,
  DegradedCapabilityCodeSchema,
  DegradedCapabilitySchema,
  EnvironmentService,
  HelloRequestSchema,
  HelloResponseSchema,
  OpenHeaderSchema,
  StatusCode,
  StatusCodeSchema,
  TrailerSchema,
  type DaemonDescriptor,
  type DegradedCapability,
  type HelloRequest,
  type HelloResponse,
  type OpenHeader,
  type Trailer,
} from "./gen/index.ts";
export {
  createDaemonRpcClient,
  type DaemonRpcClient,
  type DaemonRpcClientOptions,
  type RpcCallOptions,
  type ServerStreamContext,
  type ServerStreamHandler,
} from "./rpc-client.ts";
export {
  createDaemonRpcServer,
  type DaemonRpcServer,
  type RpcHandlerContext,
  type ServerPushOptions,
  type ServerPushStream,
} from "./rpc-server.ts";
export type {
  MessageInit,
  ProtoMessageSchema,
  ProtoMethodSpec,
  RpcMethodKind,
} from "./schema-types.ts";
