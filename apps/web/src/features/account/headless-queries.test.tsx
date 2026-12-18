import { createECDH, generateKeyPairSync, randomUUID, sign, webcrypto } from "node:crypto";

import { ownerDevicesQueryOptions, useOwnerDeviceAction } from "@sigo/access/headless";
import { AccountApi, AccountSessionExpired } from "@sigo/accounts/client";
import {
  accountEnvironmentsQueryOptions,
  accountSessionQueryOptions,
  resetServiceAccountQueries,
  useEndAccountSession,
  useRefreshAccountEnvironments,
  useRefreshAccountSession,
} from "@sigo/accounts/headless";
import { CloudRequestError } from "@sigo/cloud-environments/client";
import {
  createCloudEnvironmentRequestSchema,
  type CreateCloudEnvironmentRequest,
} from "@sigo/cloud-environments/contract";
import {
  cloudEnvironmentStatusQueryOptions,
  cloudUsageQueryOptions,
  useProvisionCloudEnvironment,
} from "@sigo/cloud-environments/headless";
import { connectorsQueryOptions, useBotConnectors } from "@sigo/connectors/headless";
import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";
import {
  modelAccessOverviewQueryOptions,
  useModelAccessMutations,
} from "@sigo/model-access/headless";
import { routinesQueryOptions, useBotRoutines } from "@sigo/routines/headless";
import { skillsListQueryOptions, useBotSkills } from "@sigo/skills/headless";
import { createSigoQueryClient, remoteEnvironmentKey } from "@sigo/state/react";
import { QueryClientProvider, useQuery, type QueryClient } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { PropsWithChildren } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";

const service = "https://first.example";
const otherService = "https://other.example";
const environment = remoteEnvironmentKey({ origin: service, environmentId: "same-id" });
const otherEnvironment = remoteEnvironmentKey({ origin: otherService, environmentId: "same-id" });
const bot = "bot-1";

function queryWrapper(client: QueryClient) {
  return function Wrapper({ children }: PropsWithChildren) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  };
}

const stubSkills = {
  skills: [],
  catalog: {
    entries: [],
    excludedTaintedCount: 0,
    truncatedCount: 0,
    estimatedTokens: 0,
    maxTokens: 1,
    promptText: "",
  },
};

describe("Bot settings public queries", () => {
  test.each([
    {
      name: "skills",
      read: (client: QueryClient, key: string, postJson: () => Promise<unknown>) =>
        client.fetchQuery(skillsListQueryOptions(key, createFakeRpcClient(postJson), bot)),
      useWrite(postJson: () => Promise<unknown>) {
        const { mutateAsync } = useBotSkills(
          environment,
          createFakeRpcClient(postJson),
          bot,
          false,
        ).deleteSkill;
        return () => mutateAsync({ skillId: "skill-1" });
      },
      response: { deleted: true, skillId: "skill-1" },
      data: stubSkills,
    },
    {
      name: "connectors",
      read: (client: QueryClient, key: string, postJson: () => Promise<unknown>) =>
        client.fetchQuery(connectorsQueryOptions(key, createFakeRpcClient(postJson), bot)),
      useWrite(postJson: () => Promise<unknown>) {
        const { mutateAsync } = useBotConnectors(
          environment,
          createFakeRpcClient(postJson),
          bot,
          false,
        ).removeMcp;
        return () => mutateAsync("conn-1");
      },
      response: { removed: true, connectionId: "conn-1" },
      data: { environmentId: "same-id", catalog: [], connections: [], grants: [] },
    },
    {
      name: "routines",
      read: (client: QueryClient, key: string, postJson: () => Promise<unknown>) =>
        client.fetchQuery(routinesQueryOptions(key, createFakeRpcClient(postJson), bot)),
      useWrite(postJson: () => Promise<unknown>) {
        const { mutateAsync } = useBotRoutines(
          environment,
          createFakeRpcClient(postJson),
          bot,
          false,
        ).remove;
        return () => mutateAsync({ routineId: "routine-1" });
      },
      response: { deleted: true, routineId: "routine-1" },
      data: { routines: [], notificationsMuted: false, nextScheduledWakeAt: null },
    },
    {
      name: "model access",
      read: (client: QueryClient, key: string, postJson: () => Promise<unknown>) =>
        client.fetchQuery(modelAccessOverviewQueryOptions(key, createFakeRpcClient(postJson), bot)),
      useWrite(postJson: () => Promise<unknown>) {
        const { mutateAsync } = useModelAccessMutations(
          environment,
          createFakeRpcClient(postJson),
        ).disconnectCredential;
        return () => mutateAsync({ credentialId: "credential-1" });
      },
      response: { deleted: true, credentialId: "credential-1", updatedBotIds: [] },
      data: {
        environmentId: "same-id",
        credentials: [],
        detectedClis: [],
        codingPlans: [],
        botModels: [],
        quotaWindows: [],
      },
    },
  ])(
    "$name cache isolates repeated Environment IDs and invalidates one Environment on write",
    async ({ read, useWrite, response, data }) => {
      const client = createSigoQueryClient({
        defaultOptions: { queries: { staleTime: Infinity } },
      });
      const first = vi.fn().mockResolvedValue(data);
      const second = vi.fn().mockResolvedValue(data);
      await expect(read(client, environment, first)).resolves.toEqual(data);
      await expect(read(client, environment, first)).resolves.toEqual(data);
      await expect(read(client, otherEnvironment, second)).resolves.toEqual(data);
      expect(first).toHaveBeenCalledTimes(1);
      expect(second).toHaveBeenCalledTimes(1);

      const conflict = Object.assign(new Error("Conflict"), { status: 409, code: "conflict" });
      const post = vi.fn().mockRejectedValueOnce(conflict).mockResolvedValue(response);
      const { result, unmount } = renderHook(() => useWrite(post), {
        wrapper: queryWrapper(client),
      });
      await act(async () => {
        await expect(result.current()).rejects.toBe(conflict);
      });
      expect(post).toHaveBeenCalledTimes(1);
      await act(async () => {
        await expect(result.current()).resolves.toEqual(response);
      });
      await expect(read(client, environment, first)).resolves.toEqual(data);
      await expect(read(client, otherEnvironment, second)).resolves.toEqual(data);
      expect(first).toHaveBeenCalledTimes(2);
      expect(second).toHaveBeenCalledTimes(1);
      unmount();
      client.clear();
    },
  );
});

describe("Account, Access, and Cloud query policy", () => {
  const clients = new Set<QueryClient>();
  const queryClient = () => {
    const client = createSigoQueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
    clients.add(client);
    return client;
  };
  afterEach(() => {
    for (const client of clients) client.clear();
    clients.clear();
    vi.unstubAllGlobals();
  });

  test("401 reaches the caller once and ending one Account session preserves the other Service cache", async () => {
    const client = queryClient();
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(Response.json({ quota: 3, environments: [] }));
    vi.stubGlobal("fetch", fetch);
    function query(origin: string) {
      const api = new AccountApi(new URL(origin), { bearer: () => "test-session" });
      return accountEnvironmentsQueryOptions(origin, (signal) => api.readEnvironments(signal));
    }
    await expect(client.fetchQuery(query(service))).rejects.toBeInstanceOf(AccountSessionExpired);
    await expect(client.fetchQuery(query(otherService))).resolves.toEqual({
      quota: 3,
      environments: [],
    });
    const { result } = renderHook(() => useEndAccountSession(service, async () => undefined), {
      wrapper: queryWrapper(client),
    });
    await act(() => result.current.mutateAsync());
    await expect(client.fetchQuery(query(otherService))).resolves.toEqual({
      quota: 3,
      environments: [],
    });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  test("directory refresh verifies certificates and keeps a newer certificate across out-of-order responses", async () => {
    vi.stubGlobal("crypto", webcrypto);
    const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const pinJwk = publicKey.export({ format: "jwk" });
    const identityPin = Buffer.concat([
      Buffer.of(4),
      Buffer.from(pinJwk.x ?? "", "base64url"),
      Buffer.from(pinJwk.y ?? "", "base64url"),
    ]).toString("base64url");
    const environmentId = randomUUID();
    const now = Date.now();
    const certificate = (notAfter: number, signer = privateKey) => {
      const publicKey = createECDH("prime256v1").generateKeys().toString("base64url");
      const signature = sign(
        "sha256",
        Buffer.from(
          `Sigo channel key certificate\0${environmentId}\u00002\0${publicKey}\0${notAfter}`,
        ),
        { key: signer, dsaEncoding: "ieee-p1363" },
      ).toString("base64url");
      return { environmentId, protocolVersion: 2, publicKey, notAfter, signature };
    };
    const old = certificate(now + 30_000);
    const current = certificate(now + 60_000);
    const wrongSigner = certificate(
      now + 90_000,
      generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey,
    );
    const expired = certificate(now - 1);
    const generation = randomUUID();
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockImplementationOnce(() => directory(wrongSigner))
        .mockImplementationOnce(() => directory(current))
        .mockImplementationOnce(() => directory(wrongSigner))
        .mockImplementationOnce(() => directory(old))
        .mockImplementationOnce(() => directory(expired)),
    );
    function directory(channelKeyCertificate: ReturnType<typeof certificate>) {
      return Response.json({
        quota: 3,
        environments: [
          {
            id: environmentId,
            name: "Studio",
            publicKey: identityPin,
            generation,
            linkedAt: new Date(now),
            online: true,
            latencyMs: null,
            lastSeenAt: null,
            channelKeyCertificate,
          },
        ],
      });
    }
    const client = queryClient();
    const api = new AccountApi(new URL(service), { bearer: () => "test-session" });
    const options = {
      ...accountEnvironmentsQueryOptions(service, (signal) => api.readEnvironments(signal)),
      staleTime: 0,
    };
    const read = async () =>
      (await client.fetchQuery(options)).environments[0]?.channelKeyCertificate;
    await expect(read()).resolves.toBeUndefined();
    await expect(read()).resolves.toEqual(current);
    await expect(read()).resolves.toEqual(current);
    await expect(read()).resolves.toEqual(current);
    await resetServiceAccountQueries(client, service);
    await expect(read()).resolves.toBeUndefined();
  });

  test("refreshing an expired Account session does not replay its rejected directory read", async () => {
    const client = queryClient();
    const readSession = vi.fn().mockResolvedValue(null);
    const readDirectory = vi.fn().mockRejectedValue(new AccountSessionExpired());
    const session = accountSessionQueryOptions(service, readSession);
    const directory = accountEnvironmentsQueryOptions(service, readDirectory);

    const { result } = renderHook(
      () => {
        useQuery(session);
        useQuery(directory);
        return useRefreshAccountSession(service);
      },
      { wrapper: queryWrapper(client) },
    );

    await waitFor(() => expect(readDirectory).toHaveBeenCalledTimes(1));
    act(() => result.current());
    await waitFor(() => expect(readSession).toHaveBeenCalledTimes(2));
    expect(readDirectory).toHaveBeenCalledTimes(1);
  });

  test("replacing an Account session with a QR handoff reads the new account only in that Service", async () => {
    const client = queryClient();
    const previousSession = {
      user: { id: "u1", name: "Ada", email: "ada@example.com" },
      session: { expiresAt: new Date("2030-01-01") },
    };
    const newSession = {
      ...previousSession,
      user: { id: "u2", name: "Bea", email: "bea@example.com" },
    };
    const read = vi.fn().mockResolvedValueOnce(previousSession).mockResolvedValue(newSession);
    const first = accountSessionQueryOptions(service, read);
    const second = accountSessionQueryOptions(otherService, async () => previousSession);

    await expect(client.fetchQuery(first)).resolves.toEqual(previousSession);
    await expect(client.fetchQuery(second)).resolves.toEqual(previousSession);
    await resetServiceAccountQueries(client, service);
    await expect(client.fetchQuery(first)).resolves.toEqual(newSession);
    await expect(client.fetchQuery(second)).resolves.toEqual(previousSession);
    expect(read).toHaveBeenCalledTimes(2);
  });

  test("changing a local access policy invalidates only that host's device directory", async () => {
    const client = queryClient();
    const owner = { kind: "host", key: "local:computer" } as const;
    const remote = { kind: "environment", key: "local:computer" } as const;
    const stubDevices = { policy: "trust", devices: [], revoked: [], approvals: [] };
    const read = vi
      .fn()
      .mockResolvedValueOnce(stubDevices)
      .mockResolvedValue({
        ...stubDevices,
        policy: "approve",
      });
    const port = { list: read, apply: vi.fn().mockResolvedValue(undefined) };
    const ownerOptions = ownerDevicesQueryOptions(owner, port);
    const remoteRead = vi.fn().mockResolvedValue(stubDevices);
    const remoteOptions = ownerDevicesQueryOptions(remote, { ...port, list: remoteRead });
    await client.fetchQuery(ownerOptions);
    await client.fetchQuery(remoteOptions);
    const { result } = renderHook(() => useOwnerDeviceAction(owner, port), {
      wrapper: queryWrapper(client),
    });
    await act(() => result.current.mutateAsync({ action: "policy", policy: "approve" }));
    await expect(client.fetchQuery(ownerOptions)).resolves.toMatchObject({ policy: "approve" });
    await expect(client.fetchQuery(remoteOptions)).resolves.toMatchObject({ policy: "trust" });
    expect(read).toHaveBeenCalledTimes(2);
    expect(remoteRead).toHaveBeenCalledTimes(1);
  });

  test("Cloud first-use provisioning submits a valid request and invalidates only its Service", async () => {
    const client = queryClient();
    const cloudId = "01234567-89ab-4def-8123-456789abcdef";
    const stubStatus = {
      environmentId: cloudId,
      accountId: "u1",
      state: "hibernated",
      containerInstanceId: null,
      startedAt: null,
      hibernatedAt: null,
      lastHeartbeatAt: null,
      nextWakeAt: null,
      activeBackupKey: null,
      quotaExhausted: false,
    };
    const stubUsage = {
      accountId: "u1",
      day: "2026-12-11",
      plan: "pro",
      limitSeconds: 3600,
      usedSeconds: 0,
      remainingSeconds: 3600,
      usageRatio: 0,
      warning80: false,
      exhausted: false,
      resetsAt: "2026-12-12T00:00:00.000Z",
      environments: [],
    };
    const provisions: CreateCloudEnvironmentRequest[] = [];
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (!(input instanceof URL)) throw new Error("Expected a Cloud Service URL.");
      if (init?.method === "POST") {
        if (typeof init.body !== "string") throw new Error("Expected a Cloud provision request.");
        provisions.push(createCloudEnvironmentRequestSchema.parse(JSON.parse(init.body)));
      }
      return Response.json(input.pathname === "/v1/cloud/usage" ? stubUsage : stubStatus);
    });
    const cloudClient = (origin: string) => () => ({
      serviceOrigin: origin,
      bearerToken: "test-session",
      fetch,
    });
    const first = cloudUsageQueryOptions(service, cloudClient(service));
    const second = cloudUsageQueryOptions(otherService, cloudClient(otherService));
    const status = cloudEnvironmentStatusQueryOptions(service, cloudId, cloudClient(service));
    await client.fetchQuery(first);
    await client.fetchQuery(second);
    await client.fetchQuery(status);

    const { result } = renderHook(
      () =>
        useProvisionCloudEnvironment(
          service,
          cloudClient(service),
          () => cloudId,
          useRefreshAccountEnvironments(service),
        ),
      { wrapper: queryWrapper(client) },
    );
    await act(() => result.current.mutateAsync({}));
    expect(provisions).toEqual([{ environmentId: cloudId, name: "Cloud environment" }]);
    await client.fetchQuery(first);
    await client.fetchQuery(second);
    await client.fetchQuery(status);
    expect(fetch.mock.calls.map(([url]) => url instanceof URL && url.origin)).toEqual([
      service,
      otherService,
      service,
      service,
      service,
      service,
    ]);
  });

  test("Cloud provisioning returns a typed 409 without replay", async () => {
    const client = queryClient();
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ error: "environment_exists" }, { status: 409 }));
    const cloudClient = () => ({ serviceOrigin: service, bearerToken: "test-session", fetch });
    const { result } = renderHook(
      () =>
        useProvisionCloudEnvironment(
          service,
          cloudClient,
          () => "01234567-89ab-4def-8123-456789abcdef",
          useRefreshAccountEnvironments(service),
        ),
      { wrapper: queryWrapper(client) },
    );
    await act(async () => {
      await expect(result.current.mutateAsync({})).rejects.toBeInstanceOf(CloudRequestError);
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(cloudUsageQueryOptions(service, cloudClient).queryKey).toEqual([
      "service",
      service,
      "cloud",
      "usage",
    ]);
  });
});
