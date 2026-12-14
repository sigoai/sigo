import {
  getModelProvider,
  type ConnectModelCredentialRequest,
  type ConnectModelCredentialResponse,
  type CredentialBalanceResult,
  type DisconnectModelCredentialRequest,
  type DisconnectModelCredentialResponse,
  type GetCredentialBalanceRequest,
  type ModelCredentialStatus,
  type ModelCredentialSummary,
  type ModelReadiness,
  type ModelSlotConfig,
  type RecheckModelCredentialRequest,
  type RecheckModelCredentialResponse,
  type ReplaceModelCredentialRequest,
  type ReplaceModelCredentialResponse,
} from "../contract.ts";
import { ModelAccessError } from "../domain/model-access-error.ts";
import { fetchCredentialBalance } from "../infrastructure/balance-fetch.ts";
import { ProviderCredentialConflictError } from "../infrastructure/model-access-store.ts";
import { probeModelProvider } from "../infrastructure/provider-probe.ts";
import {
  probeStoredCredential,
  type ModelAccessServiceContext,
} from "./model-access-credential-probe.ts";
import type { DecryptedModelCredential } from "./model-access-service-types.ts";

export interface CredentialServiceOperations {
  listCredentials(): ModelCredentialSummary[];
  listDecryptedCredentials(): DecryptedModelCredential[];
  readDecryptedSecret(credentialId: string): string | undefined;
  connectCredential(
    request: ConnectModelCredentialRequest,
  ): Promise<ConnectModelCredentialResponse>;
  replaceCredential(
    request: ReplaceModelCredentialRequest,
  ): Promise<ReplaceModelCredentialResponse>;
  recheckCredential(
    request: RecheckModelCredentialRequest,
  ): Promise<RecheckModelCredentialResponse>;
  disconnectCredential(
    request: DisconnectModelCredentialRequest,
  ): DisconnectModelCredentialResponse;
  getCredentialBalance(request: GetCredentialBalanceRequest): Promise<CredentialBalanceResult>;
  updateCredentialStatus(
    credentialId: string,
    status: ModelCredentialStatus,
    checkedAt?: number,
  ): boolean;
  markCredentialRejected(credentialId: string): void;
}

export function createCredentialOperations(
  ctx: ModelAccessServiceContext,
): CredentialServiceOperations {
  const { store, options, clock, readinessOf, readinessInputsChanged } = ctx;

  function updateCredentialStatus(
    credentialId: string,
    status: ModelCredentialStatus,
    checkedAt?: number,
  ): boolean {
    const effectiveCheckedAt = checkedAt ?? clock();
    const result = store.updateCredentialStatus(credentialId, status, effectiveCheckedAt);
    if (result.changed) readinessInputsChanged();
    return result.updated;
  }

  return {
    listCredentials(): ModelCredentialSummary[] {
      return store.listCredentials();
    },

    listDecryptedCredentials(): DecryptedModelCredential[] {
      const out: DecryptedModelCredential[] = [];
      for (const summary of store.listCredentials()) {
        const apiKey = store.readDecryptedSecret(summary.id);
        if (apiKey !== undefined) {
          out.push({ summary, apiKey });
        }
      }
      return out;
    },

    readDecryptedSecret(credentialId: string): string | undefined {
      return store.readDecryptedSecret(credentialId);
    },

    async connectCredential(
      request: ConnectModelCredentialRequest,
    ): Promise<ConnectModelCredentialResponse> {
      const existingForProvider = store
        .listCredentials()
        .find((item) => item.provider === request.provider);
      if (existingForProvider) {
        throw new ModelAccessError({
          kind: "invalid_request",
          code: "provider_already_connected",
          message: `A credential for "${request.provider}" is already connected on this computer.`,
          retryable: false,
          billingMode: "byok_api",
        });
      }

      const providerDef = getModelProvider(request.provider);
      const modelId = request.modelId?.trim() || providerDef.recommendedModel;
      const baseUrlOverride = options.providerBaseUrls?.[request.provider];
      const probe = await probeModelProvider({
        provider: request.provider,
        apiKey: request.apiKey,
        modelId,
        ...(options.fetchFn !== undefined && { fetchFn: options.fetchFn }),
        ...(baseUrlOverride !== undefined && { baseUrlOverride }),
      });
      if (!probe.ok) {
        throw new ModelAccessError(probe.error);
      }

      const checkedAt = clock();
      let saved: ModelCredentialSummary;
      try {
        saved = store.saveCredential({
          provider: request.provider,
          mode: "byok_api",
          apiKey: request.apiKey,
          status: "ok",
          checkedAt,
          ...(probe.region !== undefined && { region: probe.region }),
          protocol: providerDef.protocol,
          now: checkedAt,
        });
      } catch (error: unknown) {
        if (error instanceof ProviderCredentialConflictError) {
          throw new ModelAccessError({
            kind: "invalid_request",
            code: "provider_already_connected",
            message: `A credential for "${request.provider}" is already connected on this computer.`,
            retryable: false,
            billingMode: "byok_api",
          });
        }
        throw error;
      }

      let slots: ModelSlotConfig | undefined;
      let readiness: ModelReadiness | undefined;
      if (request.botId !== undefined) {
        const brain = {
          mode: "byok_api" as const,
          provider: request.provider,
          modelId: probe.modelId,
          credentialId: saved.id,
        };
        const routineCheap = store.getRoutineModelOverride(request.botId);
        slots = store.upsertBotModel({
          botId: request.botId,
          brain,
          ...(routineCheap !== undefined && { routineCheap }),
          now: checkedAt,
        });
        readiness = readinessOf(request.botId);
      }

      options.onCredentialsChanged?.();
      readinessInputsChanged();
      return {
        credential: saved,
        ...(slots !== undefined && { slots }),
        ...(readiness !== undefined && { readiness }),
      };
    },

    async replaceCredential(
      request: ReplaceModelCredentialRequest,
    ): Promise<ReplaceModelCredentialResponse> {
      const existing = store.getCredential(request.credentialId);
      if (!existing) {
        throw new ModelAccessError({
          kind: "credential_missing",
          code: "credential_not_found",
          message: "That credential was not found on this computer.",
          retryable: false,
        });
      }

      const probe = await probeStoredCredential(ctx, {
        existing,
        apiKey: request.apiKey,
        modelId: request.modelId,
      });
      if (!probe.ok) throw probe.error;

      const now = clock();
      const updated = store.replaceCredentialSecret({
        id: existing.id,
        apiKey: request.apiKey,
        status: "ok",
        checkedAt: now,
        ...(probe.region !== undefined && { region: probe.region }),
        now,
      });
      if (!updated) {
        throw new ModelAccessError({
          kind: "credential_missing",
          code: "credential_not_found",
          message: "That credential was not found on this computer.",
          retryable: false,
        });
      }

      options.onCredentialsChanged?.();
      readinessInputsChanged();
      return { credential: updated };
    },

    async recheckCredential(
      request: RecheckModelCredentialRequest,
    ): Promise<RecheckModelCredentialResponse> {
      const existing = store.getCredential(request.credentialId);
      const apiKey = existing ? store.readDecryptedSecret(existing.id) : undefined;
      if (!existing || apiKey === undefined) {
        throw new ModelAccessError({
          kind: "credential_missing",
          code: "credential_not_found",
          message: "That credential was not found on this computer.",
          retryable: false,
        });
      }

      const probe = await probeStoredCredential(ctx, { existing, apiKey });
      const probeOk = probe.ok;
      const errorCode = probe.ok ? undefined : probe.errorCode;
      const resolvedRegion = probe.ok ? (probe.region ?? existing.region) : existing.region;

      const now = clock();
      const nextStatus = probeOk
        ? "ok"
        : errorCode === "invalid_key"
          ? "invalid_key"
          : errorCode === "out_of_credit"
            ? "out_of_credit"
            : existing.status;

      const updated = store.updateCredentialCheckStatus({
        id: existing.id,
        status: nextStatus,
        checkedAt: now,
        ...(resolvedRegion !== undefined && { region: resolvedRegion }),
        now,
      });
      if (!updated) {
        throw new ModelAccessError({
          kind: "credential_missing",
          code: "credential_not_found",
          message: "That credential was not found on this computer.",
          retryable: false,
        });
      }

      if (updated.status !== existing.status || updated.region !== existing.region) {
        options.onCredentialsChanged?.();
      }
      readinessInputsChanged();
      return {
        credential: updated,
        ok: probeOk,
        ...(errorCode !== undefined && { errorCode }),
      };
    },

    disconnectCredential(
      request: DisconnectModelCredentialRequest,
    ): DisconnectModelCredentialResponse {
      if (request.replacement?.credentialId === request.credentialId) {
        throw new ModelAccessError({
          kind: "invalid_request",
          code: "invalid_replacement_model",
          message: "Choose a different model than the credential being disconnected.",
          retryable: false,
        });
      }

      const outcome = store.disconnectCredential({
        credentialId: request.credentialId,
        ...(request.replacement !== undefined && { replacement: request.replacement }),
        now: clock(),
      });

      if (outcome.kind === "not_found") {
        throw new ModelAccessError({
          kind: "credential_missing",
          code: "credential_not_found",
          message: "That credential was not found on this computer.",
          retryable: false,
        });
      }
      if (outcome.kind === "in_use") {
        throw new ModelAccessError({
          kind: "invalid_request",
          code: "credential_in_use",
          message: "Choose a replacement model for the Bots using this key before disconnecting.",
          retryable: false,
        });
      }

      options.onCredentialsChanged?.();
      readinessInputsChanged();
      return {
        deleted: true,
        credentialId: request.credentialId,
        updatedBotIds: outcome.updatedBotIds,
      };
    },

    async getCredentialBalance(
      request: GetCredentialBalanceRequest,
    ): Promise<CredentialBalanceResult> {
      const existing = store.getCredential(request.credentialId);
      const apiKey = existing ? store.readDecryptedSecret(existing.id) : undefined;
      if (!existing || apiKey === undefined) {
        throw new ModelAccessError({
          kind: "credential_missing",
          code: "credential_not_found",
          message: "That credential was not found on this computer.",
          retryable: false,
        });
      }
      const baseUrlOverride =
        existing.provider === "custom" ? undefined : options.providerBaseUrls?.[existing.provider];
      return fetchCredentialBalance({
        credentialId: existing.id,
        provider: existing.provider,
        apiKey,
        ...(existing.region !== undefined && { region: existing.region }),
        ...(options.fetchFn !== undefined && { fetchFn: options.fetchFn }),
        ...(baseUrlOverride !== undefined && { baseUrlOverride }),
      });
    },

    updateCredentialStatus,

    markCredentialRejected(credentialId: string): void {
      updateCredentialStatus(credentialId, "invalid_key");
    },
  };
}
