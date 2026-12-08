import type { z } from "zod";

/** Lifecycle states for a DecisionCard (pending -> answered | expired | superseded). */
export type DecisionCardStatus = "pending" | "answered" | "expired" | "superseded";

/** Persisted DecisionCard record with optimistic CAS version counter. */
export interface DecisionCard<K extends string = string, TPayload = unknown, TAnswer = unknown> {
  readonly id: string;
  readonly scopeId: string;
  readonly kind: K;
  readonly intentHash: string;
  readonly status: DecisionCardStatus;
  readonly version: number;
  readonly payload: TPayload;
  readonly answer?: TAnswer;
  readonly answeredBy?: string;
  readonly supersededBy?: string;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly expiresAt?: number;
  readonly settledAt?: number;
}

/** Validation outcome returned by a DecisionKindSpec's custom answer validator. */
export type DecisionAnswerValidation =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: string };

/** Open specification for registering a domain-specific DecisionCard kind. */
export interface DecisionKindSpec<
  K extends string = string,
  TPayload = unknown,
  TAnswer = unknown,
> {
  readonly kind: K;
  readonly payloadSchema: z.ZodType<TPayload>;
  readonly answerSchema: z.ZodType<TAnswer>;
  /** Optional default time-to-live applied when callers omit `expiresAt`. */
  readonly defaultTtlMs?: number;
  /** Optional domain-level cross-field validation comparing payload and answer. */
  readonly validateAnswer?: (payload: TPayload, answer: TAnswer) => DecisionAnswerValidation;
}

/** Erased DecisionKindSpec stored in a registry. */
export interface AnyDecisionKindSpec {
  readonly kind: string;
  readonly payloadSchema: z.ZodType;
  readonly answerSchema: z.ZodType;
  readonly defaultTtlMs?: number;
  readonly validateAnswer?: (payload: unknown, answer: unknown) => DecisionAnswerValidation;
}

/** Open registry mapping kind names to their schema and validation specifications. */
export interface DecisionKindRegistry {
  register<K extends string, TPayload, TAnswer>(spec: DecisionKindSpec<K, TPayload, TAnswer>): void;
  get(kind: string): AnyDecisionKindSpec | undefined;
  list(): readonly AnyDecisionKindSpec[];
}

/** Result of creating a DecisionCard with `(scopeId, intentHash)` deduplication. */
export interface DecisionCreateResult {
  readonly created: boolean;
  readonly card: DecisionCard;
}

/** Discriminated result of an optimistic CAS transition on a DecisionCard. */
export type DecisionTransitionResult =
  | { readonly ok: true; readonly card: DecisionCard }
  | {
      readonly ok: false;
      readonly reason:
        | "not_found"
        | "conflict"
        | "already_settled"
        | "expired"
        | "invalid_answer"
        | "unknown_kind";
      readonly detail?: string;
      readonly current?: DecisionCard;
    };

/** Startup crash-recovery hooks invoked for overdue and still-pending cards. */
export interface DecisionRecoveryHooks {
  readonly onExpired?: (card: DecisionCard) => void;
  readonly onPending?: (card: DecisionCard) => void;
}

/** Summary of cards processed during startup crash recovery. */
export interface DecisionRecoverySummary {
  readonly expired: readonly DecisionCard[];
  readonly pending: readonly DecisionCard[];
}
