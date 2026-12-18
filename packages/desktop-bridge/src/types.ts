import type { MessageInitShape } from "@bufbuild/protobuf";

import type {
  SensitiveAccountActionRequestSchema,
  SensitiveAccountActionResponse,
  SensitiveActionErrorCode,
} from "./gen/sigo/desktop_bridge/v1/desktop_bridge_pb.ts";

export type DesktopBridgeAuthStatus = "pending" | "authenticated" | "signed_out";

export interface DesktopBridgeAccountSnapshot {
  readonly status: DesktopBridgeAuthStatus;
  readonly serviceOrigin: string | undefined;
  readonly accountId: string | undefined;
  readonly expiresAtMs: number | undefined;
  readonly hasToken: boolean;
}

export interface DesktopBridgeCreatedPersonalAccessToken {
  readonly id: string;
  readonly name: string;
  readonly displayPrefix: string;
  readonly expiresAt: number | null;
  readonly createdAt: number;
  readonly token: string;
}

export interface DesktopBridgeCreatePersonalAccessTokenInput {
  readonly name: string;
  readonly expiresInDays: number | null;
}

export class DesktopBridgeActionError extends Error {
  readonly code: SensitiveActionErrorCode;
  readonly httpStatus: number;

  constructor(code: SensitiveActionErrorCode, message: string, httpStatus: number = 0) {
    super(message || "Desktop sensitive action failed.");
    this.name = "DesktopBridgeActionError";
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

export class DesktopBridgeProtocolError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message || `Desktop bridge error (${code}).`);
    this.name = "DesktopBridgeProtocolError";
    this.code = code;
  }
}

export interface DesktopBridgeTimers {
  readonly now: () => number;
  readonly setTimeout: (callback: () => void, delayMs: number) => unknown;
  readonly clearTimeout: (handle: unknown) => void;
}

export interface DesktopBridgeClientOptions {
  readonly serviceOrigin?: string | undefined;
  readonly refreshLeadMs?: number | undefined;
  readonly expirySkewMs?: number | undefined;
  readonly requestTimeoutMs?: number | undefined;
  readonly timers?: DesktopBridgeTimers | undefined;
}

export type SensitiveAccountActionInit = NonNullable<
  MessageInitShape<typeof SensitiveAccountActionRequestSchema>["action"]
>;

export interface DesktopBridgeClient {
  readonly serviceOrigin: string | undefined;
  getSnapshot(): DesktopBridgeAccountSnapshot;
  subscribe(listener: () => void): () => void;
  getAccountToken(options?: {
    readonly forceRefresh?: boolean | undefined;
    readonly serviceOrigin?: string | undefined;
  }): Promise<string | undefined>;
  requestNativeSignIn(reason: string, serviceOrigin?: string): void;
  requestSignOut(serviceOrigin?: string): void;
  createPersonalAccessToken(
    input: DesktopBridgeCreatePersonalAccessTokenInput,
    serviceOrigin?: string,
  ): Promise<DesktopBridgeCreatedPersonalAccessToken>;
  sendSensitiveAction(
    action: SensitiveAccountActionInit,
    serviceOrigin?: string,
  ): Promise<SensitiveAccountActionResponse>;
  dispose(): void;
}
