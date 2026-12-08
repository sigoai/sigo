import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

import type { NormalizedModelError } from "../contract.ts";

export interface DnsLookupEntry {
  readonly address: string;
  readonly family: number;
}

export type HostLookupFn = (hostname: string) => Promise<readonly DnsLookupEntry[]>;

export interface EndpointGuardOptions {
  readonly lookupHost?: HostLookupFn | undefined;
  /** Strictly for automated loopback HTTPS stub tests; production code must leave this false. */
  readonly allowLoopbackForTests?: boolean | undefined;
}

export type EndpointValidationResult =
  | { readonly ok: true; readonly normalizedUrl: string; readonly resolvedIps: readonly string[] }
  | { readonly ok: false; readonly error: NormalizedModelError };

function parseIpv4Octets(ip: string): [number, number, number, number] | undefined {
  const parts = ip.split(".");
  if (parts.length !== 4) return undefined;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return undefined;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return undefined;
    nums.push(n);
  }
  return [nums[0]!, nums[1]!, nums[2]!, nums[3]!];
}

function isPrivateIpv4(ip: string): boolean {
  const octets = parseIpv4Octets(ip);
  if (!octets) return true;
  const [a, b, c] = octets;
  if (a === 0) return true; // 0.0.0.0/8 "this network"
  if (a === 10) return true; // 10.0.0.0/8 RFC1918
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 RFC1918
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // 192.0.0.0/24, 192.0.2.0/24
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 RFC1918
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmark
  if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
  if (a >= 224) return true; // Multicast & reserved
  return false;
}

function isLoopbackIp(ip: string): boolean {
  const clean = ip.replace(/^\[|\]$/g, "").toLowerCase();
  if (clean === "::1" || clean === "::ffff:127.0.0.1") return true;
  if (clean.startsWith("::ffff:")) {
    const mapped = clean.slice("::ffff:".length);
    const octets = parseIpv4Octets(mapped);
    return octets !== undefined && octets[0] === 127;
  }
  const octets = parseIpv4Octets(clean);
  return octets !== undefined && octets[0] === 127;
}

/** Return true if the IPv4 or IPv6 literal falls in loopback, RFC1918, link-local, ULA, metadata, or reserved space. */
export function isPrivateOrReservedIp(rawIp: string): boolean {
  const ip = rawIp.replace(/^\[|\]$/g, "").toLowerCase();
  const zoneIdx = ip.indexOf("%");
  const normalized = zoneIdx >= 0 ? ip.slice(0, zoneIdx) : ip;
  const version = isIP(normalized);
  if (version === 4) {
    return isPrivateIpv4(normalized);
  }
  if (version === 6) {
    if (normalized === "::" || normalized === "::1") return true;
    if (normalized.startsWith("::ffff:")) {
      const mapped = normalized.slice("::ffff:".length);
      if (isIP(mapped) === 4) return isPrivateIpv4(mapped);
      const hexMatch = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(mapped);
      if (hexMatch) {
        const hi = Number.parseInt(hexMatch[1]!, 16);
        const lo = Number.parseInt(hexMatch[2]!, 16);
        const ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
        return isPrivateIpv4(ipv4);
      }
      return true;
    }
    // fc00::/7 Unique local, fe80::/10 link-local, ff00::/8 multicast, 2001:db8::/32 docs.
    const firstHextet = normalized.split(":")[0] ?? "";
    const firstVal = Number.parseInt(firstHextet || "0", 16);
    if ((firstVal & 0xfe00) === 0xfc00) return true;
    if ((firstVal & 0xffc0) === 0xfe80) return true;
    if ((firstVal & 0xff00) === 0xff00) return true;
    if (normalized.startsWith("2001:db8:")) return true;
    return false;
  }
  return true;
}

function endpointError(code: string, message: string, detail?: string): NormalizedModelError {
  return {
    kind: "endpoint_rejected",
    code,
    message,
    retryable: false,
    billingMode: "custom_https",
    ...(detail !== undefined && { detail }),
  };
}

function isBlockedHostname(hostname: string, allowLoopbackForTests: boolean): boolean {
  const lower = hostname.toLowerCase().replace(/\.$/, "");
  if (lower === "localhost" || lower.endsWith(".localhost")) {
    return !allowLoopbackForTests;
  }
  if (lower.endsWith(".local") || lower.endsWith(".internal") || lower.endsWith(".home.arpa")) {
    return true;
  }
  if (lower === "metadata.google.internal" || lower === "metadata") {
    return true;
  }
  return false;
}

async function defaultLookupHost(hostname: string): Promise<readonly DnsLookupEntry[]> {
  const entries = await lookup(hostname, { all: true, verbatim: true });
  return entries.map((entry) => ({ address: entry.address, family: entry.family }));
}

/**
 * Validate a custom OpenAI-compatible base URL against SSRF and transport rules:
 * - HTTPS only (no plain HTTP)
 * - No embedded userinfo credentials
 * - Rejects loopback, RFC1918, link-local, cloud metadata, ULA, and reserved IPs (both literal and post-DNS)
 */
export async function validateCustomEndpointUrl(
  rawUrl: string,
  options: EndpointGuardOptions = {},
): Promise<EndpointValidationResult> {
  const allowLoopback = options.allowLoopbackForTests === true;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return {
      ok: false,
      error: endpointError("invalid_endpoint_url", "Custom endpoint must be a valid HTTPS URL."),
    };
  }

  if (parsed.protocol !== "https:") {
    return {
      ok: false,
      error: endpointError(
        "https_required",
        "Custom endpoints must use HTTPS; plain HTTP URLs are rejected.",
      ),
    };
  }

  if (parsed.username || parsed.password) {
    return {
      ok: false,
      error: endpointError(
        "endpoint_userinfo_forbidden",
        "Custom endpoint URLs must not include embedded credentials.",
      ),
    };
  }

  const hostname = parsed.hostname.replace(/^\[|\]$/g, "");
  if (!hostname) {
    return {
      ok: false,
      error: endpointError("invalid_endpoint_host", "Custom endpoint URL is missing a hostname."),
    };
  }

  if (isBlockedHostname(hostname, allowLoopback)) {
    return {
      ok: false,
      error: endpointError(
        "private_endpoint_rejected",
        `Custom endpoint host "${hostname}" is not permitted.`,
      ),
    };
  }

  const literalIpVersion = isIP(hostname);
  if (literalIpVersion !== 0) {
    const blocked = allowLoopback
      ? isPrivateOrReservedIp(hostname) && !isLoopbackIp(hostname)
      : isPrivateOrReservedIp(hostname);
    if (blocked) {
      return {
        ok: false,
        error: endpointError(
          "private_ip_rejected",
          `Custom endpoint IP "${hostname}" is in a private or reserved range.`,
        ),
      };
    }
    return {
      ok: true,
      normalizedUrl: parsed.toString().replace(/\/+$/, ""),
      resolvedIps: [hostname],
    };
  }

  const lookupHost = options.lookupHost ?? defaultLookupHost;
  let records: readonly DnsLookupEntry[];
  try {
    records = await lookupHost(hostname);
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      error: endpointError(
        "endpoint_dns_failed",
        `Could not resolve custom endpoint host "${hostname}".`,
        detail,
      ),
    };
  }

  if (records.length === 0) {
    return {
      ok: false,
      error: endpointError(
        "endpoint_dns_empty",
        `Custom endpoint host "${hostname}" did not resolve to any IP address.`,
      ),
    };
  }

  for (const record of records) {
    const blocked = allowLoopback
      ? isPrivateOrReservedIp(record.address) && !isLoopbackIp(record.address)
      : isPrivateOrReservedIp(record.address);
    if (blocked) {
      return {
        ok: false,
        error: endpointError(
          "private_ip_rejected",
          `Custom endpoint host "${hostname}" resolved to a private or reserved IP address.`,
        ),
      };
    }
  }

  return {
    ok: true,
    normalizedUrl: parsed.toString().replace(/\/+$/, ""),
    resolvedIps: records.map((record) => record.address),
  };
}
