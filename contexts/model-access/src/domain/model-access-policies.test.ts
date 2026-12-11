import { describe, expect, it } from "vitest";

import { detectInstalledCliAgents } from "../infrastructure/cli-detector.ts";
import { probeCustomOpenAiEndpoint } from "../infrastructure/endpoint-probe.ts";
import { createHostedCircuitBreaker } from "./circuit-breaker.ts";
import { isPrivateOrReservedIp, validateCustomEndpointUrl } from "./endpoint-guard.ts";
import { normalizeModelError } from "./error-normalization.ts";

describe("model-access endpoint guard, probe, CLI detection, circuit breaker, and billing isolation", () => {
  it("rejects non-HTTPS URLs, private/loopback IPs, metadata hosts, and DNS resolving to private IPs", async () => {
    expect(isPrivateOrReservedIp("127.0.0.1")).toBe(true);
    expect(isPrivateOrReservedIp("10.0.0.5")).toBe(true);
    expect(isPrivateOrReservedIp("172.16.10.1")).toBe(true);
    expect(isPrivateOrReservedIp("192.168.1.1")).toBe(true);
    expect(isPrivateOrReservedIp("169.254.169.254")).toBe(true);
    expect(isPrivateOrReservedIp("::1")).toBe(true);
    expect(isPrivateOrReservedIp("fd12:3456::1")).toBe(true);
    expect(isPrivateOrReservedIp("::ffff:127.0.0.1")).toBe(true);
    expect(isPrivateOrReservedIp("93.184.216.34")).toBe(false);

    const httpResult = await validateCustomEndpointUrl("http://api.example.com/v1");
    expect(httpResult).toMatchObject({ ok: false, error: { kind: "endpoint_rejected" } });

    const loopbackResult = await validateCustomEndpointUrl("https://127.0.0.1:8443/v1");
    expect(loopbackResult.ok).toBe(false);

    const metadataResult = await validateCustomEndpointUrl("https://169.254.169.254/latest");
    expect(metadataResult.ok).toBe(false);

    // DNS rebinding / private DNS resolution rejected.
    const dnsPrivate = await validateCustomEndpointUrl("https://internal.corp.example/v1", {
      lookupHost: async () => [{ address: "10.20.30.40", family: 4 }],
    });
    expect(dnsPrivate.ok).toBe(false);

    const publicOk = await validateCustomEndpointUrl("https://api.example.com/v1", {
      lookupHost: async () => [{ address: "93.184.216.34", family: 4 }],
    });
    expect(publicOk.ok).toBe(true);
  });

  it("rejects HTTP redirects and models failing tool-call probes, and accepts compliant endpoints", async () => {
    const publicLookup = async () => [{ address: "93.184.216.34", family: 4 }];

    const redirectRes = await probeCustomOpenAiEndpoint({
      baseUrl: "https://api.example.com/v1",
      apiKey: "sk-test-key",
      modelId: "gpt-custom",
      lookupHost: publicLookup,
      fetchFn: async () =>
        new Response(null, {
          status: 302,
          headers: { location: "https://169.254.169.254/latest" },
        }),
    });
    expect(redirectRes).toMatchObject({
      ok: false,
      error: { kind: "endpoint_redirect_rejected" },
    });

    // Model returns plain text instead of a valid tool call -> rejected.
    const noToolsRes = await probeCustomOpenAiEndpoint({
      baseUrl: "https://api.example.com/v1",
      apiKey: "sk-test-key",
      modelId: "no-tools-model",
      lookupHost: publicLookup,
      fetchFn: async () =>
        Response.json({
          choices: [{ message: { role: "assistant", content: "Hello without tools" } }],
        }),
    });
    expect(noToolsRes).toMatchObject({ ok: false, error: { kind: "tool_probe_failed" } });

    // Model returns valid function tool call -> accepted.
    const validRes = await probeCustomOpenAiEndpoint({
      baseUrl: "https://api.example.com/v1",
      apiKey: "sk-test-key",
      modelId: "tool-capable-model",
      lookupHost: publicLookup,
      fetchFn: async (_url, init) => {
        expect(init?.redirect).toBe("manual");
        return Response.json({
          choices: [
            {
              message: {
                role: "assistant",
                tool_calls: [
                  {
                    id: "call_probe_1",
                    type: "function",
                    function: {
                      name: "sigo_probe_echo",
                      arguments: JSON.stringify({ ping: "ok" }),
                    },
                  },
                ],
              },
            },
          ],
        });
      },
    });
    expect(validRes.ok).toBe(true);
  });

  it("detects locally installed claude, codex, and antigravity/agy CLIs via injectable probe", async () => {
    const detected = await detectInstalledCliAgents({
      now: () => 5_000,
      probe: {
        async which(binary) {
          if (binary === "claude") return "/usr/local/bin/claude";
          if (binary === "agy") return "/opt/homebrew/bin/agy";
          return undefined;
        },
        async version(executablePath) {
          if (executablePath.endsWith("claude")) return "claude 1.2.3";
          if (executablePath.endsWith("agy")) return "agy 0.9.0";
          return undefined;
        },
      },
    });

    const byId = new Map(detected.map((item) => [item.id, item]));
    expect(byId.get("claude-code")?.detected).toBe(true);
    expect(byId.get("claude-code")?.version).toBe("claude 1.2.3");
    expect(byId.get("codex")?.detected).toBe(false);
    expect(byId.get("antigravity")?.detected).toBe(true);
    expect(byId.get("antigravity")?.binary).toBe("agy");
    expect(byId.get("antigravity")?.brainAdapterKind).toBe("antigravity-acp");
  });

  it("trips hosted circuit breaker after repeated failures and recovers via half-open probe", () => {
    let currentTime = 10_000;
    const breaker = createHostedCircuitBreaker({
      failureThreshold: 3,
      resetTimeoutMs: 30_000,
      now: () => currentTime,
    });

    expect(breaker.canAttempt()).toBe(true);
    breaker.recordFailure();
    breaker.recordFailure();
    expect(breaker.snapshot().state).toBe("closed");

    breaker.recordFailure();
    expect(breaker.snapshot().state).toBe("open");
    expect(breaker.canAttempt()).toBe(false);

    currentTime += 30_001;
    expect(breaker.canAttempt()).toBe(true);
    expect(breaker.snapshot().state).toBe("half_open");

    breaker.recordSuccess();
    expect(breaker.snapshot().state).toBe("closed");
    expect(breaker.snapshot().consecutiveFailures).toBe(0);
  });

  it("normalizes quota errors", () => {
    const normalized = normalizeModelError(
      new Error("5-hour usage limit reached; quota resets at 2026-12-05T14:00:00Z"),
      "subscription_cli",
    );
    expect(normalized.kind).toBe("quota_exhausted");
    expect(normalized.billingMode).toBe("subscription_cli");
    expect(normalized.resetsAt).toBe(Date.parse("2026-12-05T14:00:00Z"));
  });
});
