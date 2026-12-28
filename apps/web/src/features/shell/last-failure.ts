import { useState } from "react";

/**
 * Why a read has no answer yet, or null. A query forgets its error as soon as it asks again; this keeps it until an
 * answer comes, so what the page says does not come and go with every try.
 */
export function useLastFailure({
  data,
  error,
}: {
  readonly data: unknown;
  readonly error: Error | null;
}): Error | null {
  const [last, setLast] = useState<Error | null>(null);
  const failure = data === undefined ? (error ?? last) : null;
  if (failure !== last) setLast(failure);
  return failure;
}
