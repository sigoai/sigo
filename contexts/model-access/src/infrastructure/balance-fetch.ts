import { z } from "zod";

import {
  formatCredentialBalance,
  getModelProvider,
  getProviderEndpoint,
  type ByokProviderId,
  type CredentialBalanceCurrency,
  type CredentialBalanceResult,
  type ProviderEndpointRegion,
} from "../contract.ts";

/** Default 10-second timeout for live on-demand balance queries; never persisted. */
export const CREDENTIAL_BALANCE_TIMEOUT_MS = 10_000;

export interface FetchCredentialBalanceOptions {
  readonly credentialId: string;
  readonly provider: ByokProviderId;
  readonly apiKey: string;
  readonly region?: ProviderEndpointRegion | undefined;
  readonly fetchFn?: typeof globalThis.fetch | undefined;
  readonly timeoutMs?: number | undefined;
  /** Optional base URL override for local HTTP testing. */
  readonly baseUrlOverride?: string | undefined;
}

const openRouterCreditsSchema = z.object({
  data: z.object({
    total_credits: z.number().finite(),
    total_usage: z.number().finite(),
  }),
});

const deepSeekBalanceSchema = z.object({
  balance_infos: z
    .array(
      z.object({
        currency: z.string().min(1),
        total_balance: z.union([z.number().finite(), z.string().min(1)]),
      }),
    )
    .min(1),
});

const kimiBalanceSchema = z.object({
  data: z.object({
    available_balance: z.union([z.number().finite(), z.string().min(1)]),
  }),
});

function parseFiniteNumber(raw: number | string): number | undefined {
  const value = typeof raw === "number" ? raw : Number(raw);
  return Number.isFinite(value) ? value : undefined;
}

function normalizeCurrency(
  raw: string | undefined,
  fallback: CredentialBalanceCurrency,
): CredentialBalanceCurrency {
  if (!raw) return fallback;
  const upper = raw.trim().toUpperCase();
  if (upper === "CNY" || upper === "RMB") return "CNY";
  if (upper === "USD") return "USD";
  return fallback;
}

function resolveBalanceUrl(
  provider: "openrouter" | "deepseek" | "kimi",
  region: ProviderEndpointRegion | undefined,
  baseUrlOverride: string | undefined,
): string | undefined {
  const base = (baseUrlOverride ?? getProviderEndpoint(provider, region)?.baseUrl)?.replace(
    /\/+$/,
    "",
  );
  if (!base) return undefined;
  if (provider === "openrouter") {
    return `${base}/credits`;
  }
  if (provider === "deepseek") {
    // DeepSeek serves `/user/balance` at the API root rather than under `/v1`.
    const root = base.endsWith("/v1") ? base.slice(0, -3) : base;
    return `${root}/user/balance`;
  }
  return `${base}/users/me/balance`;
}

function parseProviderBalance(
  provider: "openrouter" | "deepseek" | "kimi",
  region: ProviderEndpointRegion | undefined,
  body: unknown,
): { readonly amount: number; readonly currency: CredentialBalanceCurrency } | undefined {
  if (provider === "openrouter") {
    const parsed = openRouterCreditsSchema.safeParse(body);
    if (!parsed.success) return undefined;
    const remaining = Math.max(0, parsed.data.data.total_credits - parsed.data.data.total_usage);
    return { amount: Math.round(remaining * 100) / 100, currency: "USD" };
  }

  if (provider === "deepseek") {
    const parsed = deepSeekBalanceSchema.safeParse(body);
    if (!parsed.success) return undefined;
    const chosen =
      parsed.data.balance_infos.find((entry) => {
        const value = parseFiniteNumber(entry.total_balance);
        return value !== undefined && value > 0;
      }) ?? parsed.data.balance_infos[0];
    if (!chosen) return undefined;
    const amount = parseFiniteNumber(chosen.total_balance);
    if (amount === undefined) return undefined;
    return {
      amount: Math.round(Math.max(0, amount) * 100) / 100,
      currency: normalizeCurrency(chosen.currency, "CNY"),
    };
  }

  const parsed = kimiBalanceSchema.safeParse(body);
  if (!parsed.success) return undefined;
  const amount = parseFiniteNumber(parsed.data.data.available_balance);
  if (amount === undefined) return undefined;
  const currency: CredentialBalanceCurrency = region === "cn" ? "CNY" : "USD";
  return { amount: Math.round(Math.max(0, amount) * 100) / 100, currency };
}

/**
 * Fetch live remaining credit balance for OpenRouter, DeepSeek, or Kimi (ADR-0070).
 * Results are never persisted; failures return `{ status: "unavailable" }` cleanly.
 */
export async function fetchCredentialBalance(
  options: FetchCredentialBalanceOptions,
): Promise<CredentialBalanceResult> {
  const providerDef = getModelProvider(options.provider);
  if (
    !providerDef.supportsBalance ||
    (options.provider !== "openrouter" &&
      options.provider !== "deepseek" &&
      options.provider !== "kimi")
  ) {
    return {
      credentialId: options.credentialId,
      provider: options.provider,
      status: "unsupported",
    };
  }

  const url = resolveBalanceUrl(options.provider, options.region, options.baseUrlOverride);
  if (!url) {
    return {
      credentialId: options.credentialId,
      provider: options.provider,
      status: "unavailable",
    };
  }

  const fetchFn = options.fetchFn ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? CREDENTIAL_BALANCE_TIMEOUT_MS;

  let response: Response;
  try {
    response = await fetchFn(url, {
      method: "GET",
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        Authorization: `Bearer ${options.apiKey}`,
        Accept: "application/json",
      },
    });
  } catch {
    // Optional balance probe failures degrade cleanly to `unavailable` without disrupting management UI.
    return {
      credentialId: options.credentialId,
      provider: options.provider,
      status: "unavailable",
    };
  }

  if (response.redirected || !response.ok) {
    return {
      credentialId: options.credentialId,
      provider: options.provider,
      status: "unavailable",
    };
  }

  let body: unknown;
  try {
    body = (await response.json()) as unknown;
  } catch {
    // Non-JSON balance responses degrade cleanly to `unavailable`.
    return {
      credentialId: options.credentialId,
      provider: options.provider,
      status: "unavailable",
    };
  }

  const parsed = parseProviderBalance(options.provider, options.region, body);
  if (!parsed) {
    return {
      credentialId: options.credentialId,
      provider: options.provider,
      status: "unavailable",
    };
  }

  return {
    credentialId: options.credentialId,
    provider: options.provider,
    status: "available",
    amount: parsed.amount,
    currency: parsed.currency,
    formatted: formatCredentialBalance(parsed.amount, parsed.currency),
  };
}
