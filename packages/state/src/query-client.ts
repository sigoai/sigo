import { QueryClient, type QueryClientConfig } from "@tanstack/react-query";

const transientStatuses = new Set([502, 503, 504]);
const deterministicErrors = new Set([
  "AbortError",
  "CancelledError",
  "AccountSessionExpired",
  "AccessRefused",
  "ApprovalPending",
  "GrantRefused",
  "StaleSessionError",
  "invalid_proof",
  "session_required",
  "invalid_signature",
  "device_revoked",
  "device_access_denied",
  "access_denied",
  "grant_rejected",
]);
/** `sigo.rpc.v1.StatusCode.DEADLINE_EXCEEDED`; RPC statuses share no range with HTTP statuses. */
const RPC_DEADLINE_EXCEEDED = 4;
const networkErrors = new Set([
  "NetworkError",
  "TimeoutError",
  "ECONNREFUSED",
  "ECONNRESET",
  "ENETDOWN",
  "ENETUNREACH",
  "ETIMEDOUT",
  "EAI_AGAIN",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_SOCKET",
]);

// Browser and Expo fetch reject transport failures with TypeError and no error code.
const fetchFailureMessages = new Set([
  "Failed to fetch",
  "Load failed",
  "Network request failed",
  "NetworkError when attempting to fetch resource.",
  "fetch failed",
]);

function transientReadFailure(failureCount: number, error: unknown): boolean {
  if (failureCount >= 2 || typeof error !== "object" || error === null) return false;
  const name = "name" in error && typeof error.name === "string" ? error.name : "";
  const code = "code" in error && typeof error.code === "string" ? error.code : "";
  if (deterministicErrors.has(name) || deterministicErrors.has(code)) return false;
  if ("status" in error && typeof error.status === "number") {
    if (name === "DaemonRpcError") return error.status === RPC_DEADLINE_EXCEEDED;
    return transientStatuses.has(error.status);
  }
  if (
    "response" in error &&
    typeof error.response === "object" &&
    error.response !== null &&
    "status" in error.response &&
    typeof error.response.status === "number"
  ) {
    return transientStatuses.has(error.response.status);
  }
  return (
    (error instanceof TypeError && fetchFailureMessages.has(error.message)) ||
    networkErrors.has(name) ||
    networkErrors.has(code)
  );
}

type MutationDefaults = NonNullable<Parameters<QueryClient["defaultMutationOptions"]>[0]>;

class SigoQueryClient extends QueryClient {
  override defaultMutationOptions<T extends MutationDefaults>(options?: T): T {
    const defaults = super.defaultMutationOptions(options);
    if (defaults.retry === false && defaults.networkMode === "always") return defaults;
    return { ...defaults, retry: false, networkMode: "always" };
  }
}

export function createSigoQueryClient(config?: QueryClientConfig): QueryClient {
  return new SigoQueryClient({
    ...config,
    defaultOptions: {
      ...config?.defaultOptions,
      queries: {
        staleTime: 30_000,
        gcTime: 300_000,
        structuralSharing: true,
        retry: transientReadFailure,
        retryDelay: (failureCount) => Math.min(250 * 2 ** failureCount, 2_000),
        ...config?.defaultOptions?.queries,
      },
      mutations: {
        ...config?.defaultOptions?.mutations,
        retry: false,
        networkMode: "always",
      },
    },
  });
}
