import type { NormalizedModelError } from "../contract.ts";

/** Typed domain error surfaced by `@sigo/model-access` with a normalized error payload. */
export class ModelAccessError extends Error {
  readonly error: NormalizedModelError;

  constructor(error: NormalizedModelError) {
    super(error.message);
    this.name = "ModelAccessError";
    this.error = error;
  }
}
