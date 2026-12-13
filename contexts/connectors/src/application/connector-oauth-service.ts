import { randomBytes } from "node:crypto";

import {
  getConnectorManifest,
  type CompleteConnectorOAuthRequest,
  type CompleteConnectorOAuthResponse,
  type ConnectConnectorTokenRequest,
  type ConnectConnectorTokenResponse,
  type ConnectionGrant,
  type StartConnectorOAuthRequest,
  type StartConnectorOAuthResponse,
} from "../contract.ts";
import {
  assertAllowedConnectorUrl,
  ConnectorAuthError,
  exchangeOAuthCode,
  generatePkcePair,
  probeExternalAccount,
  type ConnectorFetchOptions,
} from "../infrastructure/http-adapters.ts";
import { buildRelayOAuthRedirectUri } from "./connector-service-helpers.ts";
import {
  ConnectorServiceError,
  OAUTH_STATE_TTL_MS,
  type ConnectorServiceOptions,
} from "./connector-service-types.ts";

export interface ConnectorOAuthMethods {
  startOAuth(input: StartConnectorOAuthRequest): StartConnectorOAuthResponse;
  completeOAuth(input: CompleteConnectorOAuthRequest): Promise<CompleteConnectorOAuthResponse>;
  connectWithToken(input: ConnectConnectorTokenRequest): Promise<ConnectConnectorTokenResponse>;
}

export function createConnectorOAuthMethods(
  options: ConnectorServiceOptions,
  clock: () => number,
  fetchOptions: ConnectorFetchOptions,
): ConnectorOAuthMethods {
  const { store } = options;

  function startOAuth(input: StartConnectorOAuthRequest): StartConnectorOAuthResponse {
    const manifest = getConnectorManifest(input.connectorId);
    if (!manifest) {
      throw new ConnectorServiceError(
        "invalid_request",
        `Unknown connector "${input.connectorId}".`,
      );
    }

    const authorizeBase = input.authorizeUrlOverride ?? manifest.oauthAuthorizeUrl;
    const tokenUrl = input.tokenUrlOverride ?? manifest.oauthTokenUrl;
    const apiBaseUrl = input.apiBaseUrlOverride ?? manifest.defaultApiBaseUrl;
    assertAllowedConnectorUrl(authorizeBase);
    assertAllowedConnectorUrl(tokenUrl);
    assertAllowedConnectorUrl(apiBaseUrl);

    const relayOrigin = input.relayOrigin ?? options.defaultRelayOrigin?.();
    const redirectUri = relayOrigin
      ? buildRelayOAuthRedirectUri(relayOrigin, input.returnTo)
      : input.returnTo;

    const pkce = generatePkcePair();
    const state = randomBytes(24).toString("base64url");
    const scopes = input.scopes && input.scopes.length > 0 ? input.scopes : manifest.defaultScopes;
    const clientId =
      input.clientId ??
      options.defaultClientIds?.[input.connectorId] ??
      `sigo-${input.connectorId}`;
    const now = clock();
    const expiresAt = now + OAUTH_STATE_TTL_MS;

    store.saveOAuthState({
      state,
      connectorId: input.connectorId,
      ...(input.botId !== undefined && { botId: input.botId }),
      codeVerifier: pkce.codeVerifier,
      redirectUri,
      returnTo: input.returnTo,
      apiBaseUrl,
      oauthTokenUrl: tokenUrl,
      clientId,
      scopes,
      ...(input.grantLevel !== undefined && { grantLevel: input.grantLevel }),
      ownWriteAuto: input.ownWriteAuto ?? true,
      expiresAt,
      now,
    });

    const authorizeUrl = new URL(authorizeBase);
    authorizeUrl.searchParams.set("response_type", "code");
    authorizeUrl.searchParams.set("client_id", clientId);
    authorizeUrl.searchParams.set("redirect_uri", redirectUri);
    authorizeUrl.searchParams.set("scope", scopes.join(" "));
    authorizeUrl.searchParams.set("state", state);
    authorizeUrl.searchParams.set("code_challenge", pkce.codeChallenge);
    authorizeUrl.searchParams.set("code_challenge_method", "S256");

    return {
      state,
      authorizeUrl: authorizeUrl.toString(),
      redirectUri,
      expiresAt,
    };
  }

  async function completeOAuth(
    input: CompleteConnectorOAuthRequest,
  ): Promise<CompleteConnectorOAuthResponse> {
    const now = clock();
    const oauthState = store.consumeOAuthState(input.state, now);
    if (!oauthState) {
      throw new ConnectorServiceError(
        "invalid_oauth_state",
        "OAuth state is missing, expired, or already used.",
      );
    }
    const manifest = getConnectorManifest(oauthState.connectorId);
    if (!manifest) {
      throw new ConnectorServiceError(
        "invalid_request",
        `Unknown connector "${oauthState.connectorId}".`,
      );
    }

    let exchanged: Awaited<ReturnType<typeof exchangeOAuthCode>>;
    try {
      exchanged = await exchangeOAuthCode(
        {
          tokenUrl: oauthState.oauthTokenUrl,
          code: input.code,
          codeVerifier: oauthState.codeVerifier,
          redirectUri: oauthState.redirectUri,
          clientId: oauthState.clientId,
        },
        fetchOptions,
      );
    } catch (error) {
      if (error instanceof ConnectorAuthError) {
        throw new ConnectorServiceError("auth_failed", error.message);
      }
      throw new ConnectorServiceError(
        "upstream_error",
        error instanceof Error ? error.message : "OAuth token exchange failed.",
      );
    }

    const accessToken = exchanged.secret.accessToken;
    if (!accessToken) {
      throw new ConnectorServiceError("auth_failed", "OAuth response omitted access_token.");
    }

    let identity: Awaited<ReturnType<typeof probeExternalAccount>>;
    try {
      identity = await probeExternalAccount(
        {
          connectorId: oauthState.connectorId,
          apiBaseUrl: oauthState.apiBaseUrl,
          accessToken,
        },
        fetchOptions,
      );
    } catch (error) {
      if (error instanceof ConnectorAuthError) {
        throw new ConnectorServiceError("auth_failed", error.message);
      }
      throw new ConnectorServiceError(
        "upstream_error",
        error instanceof Error ? error.message : "Could not verify external account identity.",
      );
    }

    const scopes = exchanged.scopes ?? oauthState.scopes;
    const completedAt = clock();
    return store.sqlite.transaction((tx) => {
      const upserted = store.upsertConnection(
        {
          connectorId: oauthState.connectorId,
          kind: "first_party",
          displayName: `${manifest.name} (${identity.externalAccountLabel})`,
          externalAccountId: identity.externalAccountId,
          externalAccountLabel: identity.externalAccountLabel,
          apiBaseUrl: oauthState.apiBaseUrl,
          scopes,
          status: "active",
          secret: exchanged.secret,
          now: completedAt,
        },
        tx,
      );

      let grant: ConnectionGrant | undefined;
      if (oauthState.botId) {
        const level = oauthState.grantLevel ?? "write";
        grant = store.setGrant(
          {
            botId: oauthState.botId,
            connectionId: upserted.connection.id,
            level,
            ownWriteAuto: oauthState.ownWriteAuto,
            now: completedAt,
          },
          tx,
        );
      }

      return {
        connection: upserted.connection,
        ...(grant !== undefined && { grant }),
        updatedExisting: upserted.updatedExisting,
      };
    });
  }

  async function connectWithToken(
    input: ConnectConnectorTokenRequest,
  ): Promise<ConnectConnectorTokenResponse> {
    const manifest = getConnectorManifest(input.connectorId);
    if (!manifest) {
      throw new ConnectorServiceError(
        "invalid_request",
        `Unknown connector "${input.connectorId}".`,
      );
    }
    const apiBaseUrl = input.apiBaseUrlOverride ?? manifest.defaultApiBaseUrl;
    assertAllowedConnectorUrl(apiBaseUrl);

    let identity: Awaited<ReturnType<typeof probeExternalAccount>>;
    try {
      identity = await probeExternalAccount(
        {
          connectorId: input.connectorId,
          apiBaseUrl,
          accessToken: input.token,
        },
        fetchOptions,
      );
    } catch (error) {
      if (error instanceof ConnectorAuthError) {
        throw new ConnectorServiceError("auth_failed", error.message);
      }
      throw new ConnectorServiceError(
        "upstream_error",
        error instanceof Error ? error.message : "Failed to verify connector token.",
      );
    }

    const now = clock();
    return store.sqlite.transaction((tx) => {
      const upserted = store.upsertConnection(
        {
          connectorId: input.connectorId,
          kind: "first_party",
          displayName:
            input.displayName?.trim() || `${manifest.name} (${identity.externalAccountLabel})`,
          externalAccountId: identity.externalAccountId,
          externalAccountLabel: identity.externalAccountLabel,
          apiBaseUrl,
          scopes: identity.scopes ?? manifest.defaultScopes,
          status: "active",
          secret: { accessToken: input.token, tokenType: "Bearer" },
          now,
        },
        tx,
      );

      let grant: ConnectionGrant | undefined;
      if (input.botId) {
        grant = store.setGrant(
          {
            botId: input.botId,
            connectionId: upserted.connection.id,
            level: input.grantLevel ?? "write",
            ownWriteAuto: input.ownWriteAuto ?? true,
            now,
          },
          tx,
        );
      }

      return {
        connection: upserted.connection,
        ...(grant !== undefined && { grant }),
        updatedExisting: upserted.updatedExisting,
      };
    });
  }

  return { startOAuth, completeOAuth, connectWithToken };
}
