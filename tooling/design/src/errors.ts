/** Readable message of anything thrown, for reasons and details shown to people. */
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
