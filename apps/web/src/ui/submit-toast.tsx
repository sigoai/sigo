import { toast } from "sonner";

/**
 * Lifecycle primitive for write-operation "loading -> settled" feedback.
 *
 * Starts `toast.loading` on submit, then updates in place (same toast id) to success / error /
 * warning when the request settles. Uses manual id replacement instead of `toast.promise` because
 * a logical failure resolved by `run()` is "promise fulfilled with business failure", which
 * `toast.promise` would treat as success; manual id lets the caller pick the tone per result.
 *
 * Copy is i18n-agnostic: `loading` and `resolve().message` are passed as localized strings by the caller.
 */
export type SubmitToastTone = "success" | "error" | "warning";

export interface SubmitToastResolution {
  readonly tone: SubmitToastTone;
  readonly message: string;
}

export interface SubmitToastOptions<T> {
  /** Loading-state copy (already localized). */
  readonly loading: string;
  /** Actual write operation (usually `mutation.mutateAsync(...)`). */
  readonly run: () => Promise<T>;
  /** Maps a resolved result to its settled tone and message. */
  readonly resolve: (result: T) => SubmitToastResolution;
  /**
   * Maps a thrown exception (network / auth, etc.) to an error message. Defaults to `err.message`.
   * Returning `null` suppresses the error toast and silently dismisses the loading toast.
   */
  readonly resolveError?: (err: unknown) => string | null;
}

/**
 * Runs one "loading -> settled" feedback cycle. Returns `run()`'s result on fulfillment or
 * `undefined` if it throws. A result whose `resolve` tone is `"error"` is still returned as-is:
 * logical failure is not an exception.
 */
export async function submitToast<T>(options: SubmitToastOptions<T>): Promise<T | undefined> {
  const id = toast.loading(options.loading);
  try {
    const result = await options.run();
    const { tone, message } = options.resolve(result);
    if (tone === "error") {
      toast.error(message, { id });
    } else if (tone === "warning") {
      toast.warning(message, { id });
    } else {
      toast.success(message, { id });
    }
    return result;
  } catch (err) {
    const message = options.resolveError
      ? options.resolveError(err)
      : err instanceof Error
        ? err.message
        : String(err);
    if (message === null) {
      toast.dismiss(id);
    } else {
      toast.error(message, { id });
    }
    return undefined;
  }
}
