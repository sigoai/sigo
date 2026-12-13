import { z } from "zod";

import {
  connectionGrantLevelSchema,
  connectionStatusSchema,
  connectorKindSchema,
} from "../contract.ts";
import type { StoredConnectionSecret } from "./connector-store-types.ts";

export interface ConnectionRow {
  readonly id: string;
  readonly environment_id: string;
  readonly connector_id: string;
  readonly kind: import("../contract.ts").ConnectorKind;
  readonly display_name: string;
  readonly external_account_id: string;
  readonly external_account_label: string;
  readonly api_base_url: string;
  readonly scopes_json: string;
  readonly status: import("../contract.ts").ConnectionStatus;
  readonly last_error: string | null;
  readonly mcp_server_url: string | null;
  readonly key_version: number | null;
  readonly wrapped_dek: string | null;
  readonly dek_iv: string | null;
  readonly dek_tag: string | null;
  readonly secret_ciphertext: string | null;
  readonly secret_iv: string | null;
  readonly secret_tag: string | null;
  readonly authorized_at: number | null;
  readonly created_at: number;
  readonly updated_at: number;
}

export interface GrantRow {
  readonly bot_id: string;
  readonly connection_id: string;
  readonly level: import("../contract.ts").ConnectionGrantLevel;
  readonly own_write_auto: number;
  readonly updated_at: number;
}

export interface McpManifestRow {
  readonly connection_id: string;
  readonly server_url: string;
  readonly server_name: string;
  readonly manifest_hash: string;
  readonly tools_json: string;
  readonly has_drift: number;
  readonly approved_at: number;
  readonly approved_by: string;
  readonly last_checked_at: number;
  readonly updated_at: number;
}

export interface OAuthStateRow {
  readonly state: string;
  readonly environment_id: string;
  readonly connector_id: "github" | "linear" | "sentry" | "slack";
  readonly bot_id: string | null;
  readonly code_verifier: string;
  readonly redirect_uri: string;
  readonly return_to: string;
  readonly api_base_url: string;
  readonly oauth_token_url: string;
  readonly client_id: string;
  readonly scopes_json: string;
  readonly grant_level: import("../contract.ts").ConnectionGrantLevel | null;
  readonly own_write_auto: number;
  readonly expires_at: number;
  readonly created_at: number;
}

const storedConnectionSecretSchema: z.ZodType<StoredConnectionSecret> = z.object({
  accessToken: z.string().min(1).optional(),
  refreshToken: z.string().min(1).optional(),
  tokenType: z.string().min(1).optional(),
  expiresAt: z.number().int().optional(),
  bearerToken: z.string().min(1).optional(),
});

export const stringArraySchema: z.ZodType<string[]> = z.array(z.string());

export const connectionRowSchema: z.ZodType<ConnectionRow> = z.object({
  id: z.string(),
  environment_id: z.string(),
  connector_id: z.string(),
  kind: connectorKindSchema,
  display_name: z.string(),
  external_account_id: z.string(),
  external_account_label: z.string(),
  api_base_url: z.string(),
  scopes_json: z.string(),
  status: connectionStatusSchema,
  last_error: z.string().nullable(),
  mcp_server_url: z.string().nullable(),
  key_version: z.number().int().nullable(),
  wrapped_dek: z.string().nullable(),
  dek_iv: z.string().nullable(),
  dek_tag: z.string().nullable(),
  secret_ciphertext: z.string().nullable(),
  secret_iv: z.string().nullable(),
  secret_tag: z.string().nullable(),
  authorized_at: z.number().int().nullable(),
  created_at: z.number().int(),
  updated_at: z.number().int(),
});

export const grantRowSchema: z.ZodType<GrantRow> = z.object({
  bot_id: z.string(),
  connection_id: z.string(),
  level: connectionGrantLevelSchema,
  own_write_auto: z.number().int(),
  updated_at: z.number().int(),
});

export const mcpManifestRowSchema: z.ZodType<McpManifestRow> = z.object({
  connection_id: z.string(),
  server_url: z.string(),
  server_name: z.string(),
  manifest_hash: z.string(),
  tools_json: z.string(),
  has_drift: z.number().int(),
  approved_at: z.number().int(),
  approved_by: z.string(),
  last_checked_at: z.number().int(),
  updated_at: z.number().int(),
});

export const oauthStateRowSchema: z.ZodType<OAuthStateRow> = z.object({
  state: z.string(),
  environment_id: z.string(),
  connector_id: z.enum(["github", "linear", "sentry", "slack"]),
  bot_id: z.string().nullable(),
  code_verifier: z.string(),
  redirect_uri: z.string(),
  return_to: z.string(),
  api_base_url: z.string(),
  oauth_token_url: z.string(),
  client_id: z.string(),
  scopes_json: z.string(),
  grant_level: connectionGrantLevelSchema.nullable(),
  own_write_auto: z.number().int(),
  expires_at: z.number().int(),
  created_at: z.number().int(),
});

export const storedSecretSchema: z.ZodType<StoredConnectionSecret> = storedConnectionSecretSchema;
