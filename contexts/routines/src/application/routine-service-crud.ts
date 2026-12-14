import { randomBytes, randomUUID } from "node:crypto";

import {
  DEFAULT_ROUTINE_COOLDOWN_MS,
  buildMaskedWebhookUrl,
  buildWebhookIngressUrl,
  type CreateRoutineRequest,
  type CreateRoutineResponse,
  type RoutineModelSlot,
  type RoutineTrigger,
  type UpdateRoutineRequest,
  type UpdateRoutineResponse,
} from "../contract.ts";
import { validateScheduleTrigger } from "../domain/schedule.ts";
import { generateWebhookCryptoMaterial, initialNextRunAt } from "./routine-service-helpers.ts";
import { type RoutineServiceRuntime } from "./routine-service-runtime.ts";
import { RoutineServiceError } from "./routine-service-types.ts";

export interface CrudOperationsApi {
  invalidatePendingProposalsForRoutine(routineId: string, now: number): void;
  isBotNotificationsMuted(botId: string): boolean;
  setBotNotificationsMuted(botId: string, muted: boolean): boolean;
  createRoutine(input: CreateRoutineRequest): Promise<CreateRoutineResponse>;
  updateRoutine(input: UpdateRoutineRequest): Promise<UpdateRoutineResponse>;
}

export function createCrudOperations(runtime: RoutineServiceRuntime): CrudOperationsApi {
  const { options, store, execution, clock, defaultHooksOrigin } = runtime;
  function invalidatePendingProposalsForRoutine(routineId: string, now: number): void {
    const pending = store.listPendingProposalsForRoutine(routineId);
    for (const proposal of pending) {
      const reason = "Stale request · already changed in Bot settings";
      store.settleProposal(proposal.id, "stale", now, reason);
      if (proposal.cardId) {
        options.onExpireStaleProposalCard?.({
          botId: proposal.botId,
          cardId: proposal.cardId,
          staleReason: reason,
        });
      }
    }
  }

  function isBotNotificationsMuted(botId: string): boolean {
    if (store.isBotMuted(botId)) return true;
    return execution.isBotNotificationsMuted?.(botId) === true;
  }

  function setBotNotificationsMuted(botId: string, muted: boolean): boolean {
    const next = store.setBotMuted(botId, muted, clock());
    options.onBotMuteChanged?.(botId, next);
    return next;
  }

  async function createRoutine(input: CreateRoutineRequest): Promise<CreateRoutineResponse> {
    const now = clock();
    const routineId = `rtn_${randomBytes(6).toString("hex")}`;
    const enabled = input.enabled ?? true;
    const modelSlot: RoutineModelSlot = input.modelSlot ?? "routineCheap";
    const cooldownMs = input.cooldownMs ?? DEFAULT_ROUTINE_COOLDOWN_MS;

    if (input.trigger.kind === "schedule") {
      const err = validateScheduleTrigger(input.trigger);
      if (err) throw new RoutineServiceError("invalid_schedule", err);
    }

    let resolvedTrigger: RoutineTrigger;
    let oneTimeWebhookUrl: string | undefined;
    let webhookMaterial:
      | {
          readonly routeId: string;
          readonly tokenHash: string;
          readonly urlOrigin: string;
          readonly ingressPublicKey: string;
          readonly ingressPrivateKeyPkcs8Base64: string;
          readonly hmacSecret?: string | undefined;
          readonly hmacHeader?: string | undefined;
          readonly hmacAlgorithm: "sha256";
          readonly relayRegistered: boolean;
        }
      | undefined;

    if (input.trigger.kind === "webhook") {
      const routeId = randomUUID();
      const urlOrigin = input.trigger.urlOrigin ?? defaultHooksOrigin();
      const cryptoMat = await generateWebhookCryptoMaterial();
      oneTimeWebhookUrl = buildWebhookIngressUrl(urlOrigin, cryptoMat.rawToken);

      let relayRegistered = false;
      if (options.relayRegistry) {
        relayRegistered = await options.relayRegistry
          .registerRoute({
            routeId,
            botId: input.botId,
            environmentId: store.environmentId,
            ingressPublicKey: cryptoMat.ingressPublicKey,
            tokenHash: cryptoMat.tokenHash,
          })
          .catch(() => false);
      }

      resolvedTrigger = {
        kind: "webhook",
        routeId,
        maskedUrl: buildMaskedWebhookUrl(urlOrigin),
        ...(input.trigger.hmacHeader !== undefined && { hmacHeader: input.trigger.hmacHeader }),
        hmacAlgorithm: "sha256",
        hasHmacSecret:
          input.trigger.hmacSecret !== undefined && input.trigger.hmacSecret.length > 0,
        relayRegistered,
      };
      webhookMaterial = {
        routeId,
        tokenHash: cryptoMat.tokenHash,
        urlOrigin,
        ingressPublicKey: cryptoMat.ingressPublicKey,
        ingressPrivateKeyPkcs8Base64: cryptoMat.ingressPrivateKeyPkcs8Base64,
        ...(input.trigger.hmacSecret !== undefined && { hmacSecret: input.trigger.hmacSecret }),
        ...(input.trigger.hmacHeader !== undefined && { hmacHeader: input.trigger.hmacHeader }),
        hmacAlgorithm: "sha256",
        relayRegistered,
      };
    } else {
      resolvedTrigger = input.trigger;
    }

    const nextRunAt = initialNextRunAt(routineId, resolvedTrigger, enabled, now);

    const routine = store.sqlite.transaction((tx) => {
      const inserted = store.insertRoutine(
        {
          id: routineId,
          environmentId: store.environmentId,
          botId: input.botId,
          name: input.name,
          instructions: input.instructions,
          trigger: resolvedTrigger,
          modelSlot,
          enabled,
          cooldownMs,
          nextRunAt,
          now,
        },
        tx,
      );
      if (webhookMaterial) {
        store.upsertWebhookEndpoint(
          {
            routeId: webhookMaterial.routeId,
            routineId,
            botId: input.botId,
            environmentId: store.environmentId,
            tokenHash: webhookMaterial.tokenHash,
            urlOrigin: webhookMaterial.urlOrigin,
            ingressPublicKey: webhookMaterial.ingressPublicKey,
            ingressPrivateKeyPkcs8Base64: webhookMaterial.ingressPrivateKeyPkcs8Base64,
            ...(webhookMaterial.hmacSecret !== undefined && {
              hmacSecret: webhookMaterial.hmacSecret,
            }),
            ...(webhookMaterial.hmacHeader !== undefined && {
              hmacHeader: webhookMaterial.hmacHeader,
            }),
            hmacAlgorithm: webhookMaterial.hmacAlgorithm,
            relayRegistered: webhookMaterial.relayRegistered,
            now,
          },
          tx,
        );
      }
      return inserted;
    });

    return {
      routine,
      ...(oneTimeWebhookUrl !== undefined && { oneTimeWebhookUrl }),
    };
  }

  async function updateRoutine(input: UpdateRoutineRequest): Promise<UpdateRoutineResponse> {
    const now = clock();
    const existing = store.getRoutine(input.routineId);
    if (!existing) {
      throw new RoutineServiceError("routine_not_found", `Routine "${input.routineId}" not found.`);
    }
    if (input.expectedVersion !== undefined && existing.version !== input.expectedVersion) {
      throw new RoutineServiceError(
        "version_conflict",
        `Routine "${input.routineId}" changed concurrently (expected v${input.expectedVersion}, actual v${existing.version}).`,
      );
    }

    let nextTrigger: RoutineTrigger | undefined;
    let oneTimeWebhookUrl: string | undefined;
    let updatedEndpoint:
      | {
          readonly routeId: string;
          readonly tokenHash: string;
          readonly urlOrigin: string;
          readonly ingressPublicKey: string;
          readonly ingressPrivateKeyPkcs8Base64: string;
          readonly hmacSecret?: string | undefined;
          readonly hmacHeader?: string | undefined;
          readonly hmacAlgorithm: "sha256";
          readonly relayRegistered: boolean;
        }
      | undefined;
    let routeToDeleteFromRelay: string | undefined;

    if (input.trigger !== undefined) {
      if (input.trigger.kind === "schedule") {
        const err = validateScheduleTrigger(input.trigger);
        if (err) throw new RoutineServiceError("invalid_schedule", err);
        nextTrigger = input.trigger;
        if (existing.trigger.kind === "webhook") {
          routeToDeleteFromRelay = existing.trigger.routeId;
        }
      } else if (input.trigger.kind === "condition") {
        nextTrigger = input.trigger;
        if (existing.trigger.kind === "webhook") {
          routeToDeleteFromRelay = existing.trigger.routeId;
        }
      } else {
        // Updating or converting to Webhook.
        const prevEndpoint = store.getWebhookEndpointByRoutineId(existing.id);
        const rotate = input.rotateWebhookToken === true || !prevEndpoint;
        const urlOrigin =
          input.trigger.urlOrigin ?? prevEndpoint?.urlOrigin ?? defaultHooksOrigin();

        if (rotate) {
          if (prevEndpoint) routeToDeleteFromRelay = prevEndpoint.routeId;
          const routeId = randomUUID();
          const cryptoMat = await generateWebhookCryptoMaterial();
          oneTimeWebhookUrl = buildWebhookIngressUrl(urlOrigin, cryptoMat.rawToken);
          let relayRegistered = false;
          if (options.relayRegistry) {
            relayRegistered = await options.relayRegistry
              .registerRoute({
                routeId,
                botId: existing.botId,
                environmentId: store.environmentId,
                ingressPublicKey: cryptoMat.ingressPublicKey,
                tokenHash: cryptoMat.tokenHash,
              })
              .catch(() => false);
          }
          const hmacSecret = input.trigger.hmacSecret ?? prevEndpoint?.hmacSecret;
          const hmacHeader = input.trigger.hmacHeader ?? prevEndpoint?.hmacHeader;
          nextTrigger = {
            kind: "webhook",
            routeId,
            maskedUrl: buildMaskedWebhookUrl(urlOrigin),
            ...(hmacHeader !== undefined && { hmacHeader }),
            hmacAlgorithm: "sha256",
            hasHmacSecret: hmacSecret !== undefined && hmacSecret.length > 0,
            relayRegistered,
          };
          updatedEndpoint = {
            routeId,
            tokenHash: cryptoMat.tokenHash,
            urlOrigin,
            ingressPublicKey: cryptoMat.ingressPublicKey,
            ingressPrivateKeyPkcs8Base64: cryptoMat.ingressPrivateKeyPkcs8Base64,
            ...(hmacSecret !== undefined && { hmacSecret }),
            ...(hmacHeader !== undefined && { hmacHeader }),
            hmacAlgorithm: "sha256",
            relayRegistered,
          };
        } else {
          const hmacSecret = input.trigger.hmacSecret ?? prevEndpoint.hmacSecret;
          const hmacHeader = input.trigger.hmacHeader ?? prevEndpoint.hmacHeader;
          nextTrigger = {
            kind: "webhook",
            routeId: prevEndpoint.routeId,
            maskedUrl: buildMaskedWebhookUrl(urlOrigin),
            ...(hmacHeader !== undefined && { hmacHeader }),
            hmacAlgorithm: "sha256",
            hasHmacSecret: hmacSecret !== undefined && hmacSecret.length > 0,
            relayRegistered: prevEndpoint.relayRegistered,
          };
          updatedEndpoint = {
            routeId: prevEndpoint.routeId,
            tokenHash: prevEndpoint.tokenHash,
            urlOrigin,
            ingressPublicKey: prevEndpoint.ingressPublicKey,
            ingressPrivateKeyPkcs8Base64: prevEndpoint.ingressPrivateKeyPkcs8Base64,
            ...(hmacSecret !== undefined && { hmacSecret }),
            ...(hmacHeader !== undefined && { hmacHeader }),
            hmacAlgorithm: "sha256",
            relayRegistered: prevEndpoint.relayRegistered,
          };
        }
      }
    }

    const effectiveTrigger = nextTrigger ?? existing.trigger;
    const effectiveEnabled = input.enabled ?? existing.enabled;
    const nextRunAt =
      input.trigger !== undefined || input.enabled !== undefined
        ? initialNextRunAt(existing.id, effectiveTrigger, effectiveEnabled, now)
        : undefined;

    const updated = store.sqlite.transaction((tx) => {
      const res = store.updateRoutine(
        existing.id,
        {
          expectedVersion: input.expectedVersion ?? existing.version,
          ...(input.name !== undefined && { name: input.name }),
          ...(input.instructions !== undefined && { instructions: input.instructions }),
          ...(nextTrigger !== undefined && { trigger: nextTrigger }),
          ...(input.modelSlot !== undefined && { modelSlot: input.modelSlot }),
          ...(input.enabled !== undefined && { enabled: input.enabled }),
          ...(input.cooldownMs !== undefined && { cooldownMs: input.cooldownMs }),
          ...(nextRunAt !== undefined && { nextRunAt }),
          now,
        },
        tx,
      );
      if (!res.ok) {
        throw new RoutineServiceError(
          res.reason === "not_found" ? "routine_not_found" : "version_conflict",
          res.reason === "not_found"
            ? `Routine "${existing.id}" not found.`
            : `Routine "${existing.id}" changed concurrently.`,
        );
      }
      if (updatedEndpoint) {
        store.upsertWebhookEndpoint(
          {
            routeId: updatedEndpoint.routeId,
            routineId: existing.id,
            botId: existing.botId,
            environmentId: store.environmentId,
            tokenHash: updatedEndpoint.tokenHash,
            urlOrigin: updatedEndpoint.urlOrigin,
            ingressPublicKey: updatedEndpoint.ingressPublicKey,
            ingressPrivateKeyPkcs8Base64: updatedEndpoint.ingressPrivateKeyPkcs8Base64,
            ...(updatedEndpoint.hmacSecret !== undefined && {
              hmacSecret: updatedEndpoint.hmacSecret,
            }),
            ...(updatedEndpoint.hmacHeader !== undefined && {
              hmacHeader: updatedEndpoint.hmacHeader,
            }),
            hmacAlgorithm: updatedEndpoint.hmacAlgorithm,
            relayRegistered: updatedEndpoint.relayRegistered,
            now,
          },
          tx,
        );
      } else if (nextTrigger && nextTrigger.kind !== "webhook") {
        store.deleteWebhookEndpointByRoutineId(existing.id, tx);
      }
      return res.routine;
    });

    if (routeToDeleteFromRelay && options.relayRegistry) {
      await options.relayRegistry.deleteRoute(routeToDeleteFromRelay).catch(() => undefined);
    }

    invalidatePendingProposalsForRoutine(updated.id, now);

    return {
      routine: updated,
      ...(oneTimeWebhookUrl !== undefined && { oneTimeWebhookUrl }),
    };
  }

  return {
    invalidatePendingProposalsForRoutine,
    isBotNotificationsMuted,
    setBotNotificationsMuted,
    createRoutine,
    updateRoutine,
  };
}
