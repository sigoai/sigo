import type { SqliteExecutor, SqliteStore } from "@sigo/sqlite-store";

import { oauthStateRowSchema, stringArraySchema } from "./connector-store-rows.ts";
import { type OAuthStateRecord, type SaveOAuthStateInput } from "./connector-store-types.ts";

export interface OAuthStateMethods {
  saveOAuthState(input: SaveOAuthStateInput, tx?: SqliteExecutor): void;
  consumeOAuthState(state: string, now: number, tx?: SqliteExecutor): OAuthStateRecord | undefined;
}

export function createOAuthStateMethods(
  sqlite: SqliteStore,
  environmentId: string,
): OAuthStateMethods {
  function execOf(tx?: SqliteExecutor): SqliteExecutor {
    return tx ?? sqlite;
  }

  function saveOAuthState(input: SaveOAuthStateInput, tx?: SqliteExecutor): void {
    const exec = execOf(tx);
    // Prune expired OAuth states on insert.
    exec.run("DELETE FROM conn_oauth_states WHERE expires_at <= ?", input.now);
    exec.run(
      `INSERT INTO conn_oauth_states (
        state, environment_id, connector_id, bot_id, code_verifier,
        redirect_uri, return_to, api_base_url, oauth_token_url, client_id,
        scopes_json, grant_level, own_write_auto, expires_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      input.state,
      environmentId,
      input.connectorId,
      input.botId ?? null,
      input.codeVerifier,
      input.redirectUri,
      input.returnTo,
      input.apiBaseUrl,
      input.oauthTokenUrl,
      input.clientId,
      JSON.stringify(input.scopes),
      input.grantLevel ?? null,
      input.ownWriteAuto ? 1 : 0,
      input.expiresAt,
      input.now,
    );
  }

  function consumeOAuthState(
    state: string,
    now: number,
    tx?: SqliteExecutor,
  ): OAuthStateRecord | undefined {
    const exec = execOf(tx);
    const raw = exec.get(
      "SELECT * FROM conn_oauth_states WHERE state = ? AND environment_id = ?",
      state,
      environmentId,
    );
    if (!raw) return undefined;
    const deleted = exec.run("DELETE FROM conn_oauth_states WHERE state = ?", state);
    if (deleted.changes === 0) return undefined;
    const row = oauthStateRowSchema.parse(raw);
    if (row.expires_at <= now) return undefined;
    return {
      state: row.state,
      environmentId: row.environment_id,
      connectorId: row.connector_id,
      ...(row.bot_id !== null && { botId: row.bot_id }),
      codeVerifier: row.code_verifier,
      redirectUri: row.redirect_uri,
      returnTo: row.return_to,
      apiBaseUrl: row.api_base_url,
      oauthTokenUrl: row.oauth_token_url,
      clientId: row.client_id,
      scopes: stringArraySchema.parse(JSON.parse(row.scopes_json)),
      ...(row.grant_level !== null && { grantLevel: row.grant_level }),
      ownWriteAuto: row.own_write_auto === 1,
      expiresAt: row.expires_at,
      createdAt: row.created_at,
    };
  }

  return { saveOAuthState, consumeOAuthState };
}
