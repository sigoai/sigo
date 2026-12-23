import { EXPLAINER_RETENTION_MS, type ExplainerHistoryDays } from "@sigo/explainers/contract";
import {
  ExplainerKernel,
  handleExplainersRequest,
  type ExplainerRenderer,
  type PublicExplainerCopy,
} from "@sigo/explainers/server";
import { openNodeSqliteStore } from "@sigo/sqlite-store";
import { expect, it, vi } from "vitest";
import { z } from "zod";

const base = "https://service.test/v1/explainers";
const account = "test-account";
const day = 24 * 60 * 60 * 1000;
const start = Date.UTC(2026, 11, 1);
const idSchema = z.object({ id: z.uuid() });

type KernelOptions = ConstructorParameters<typeof ExplainerKernel>[1];

function fixture(render?: ExplainerRenderer, options?: Partial<KernelOptions>) {
  const store = openNodeSqliteStore(":memory:");
  const objects = new Map<string, string>();
  const thumbnails = new Map<string, ArrayBuffer>();
  const kernel = new ExplainerKernel(
    {
      async put(key, data) {
        if (key.endsWith(".png")) thumbnails.set(key, data);
        else objects.set(key, new TextDecoder().decode(data));
      },
      async get(key) {
        return objects.get(key);
      },
      async getThumbnail(key) {
        return thumbnails.get(key);
      },
      async delete(keys) {
        for (const key of keys) {
          objects.delete(key);
          thumbnails.delete(key);
        }
      },
      async purgePrefix(prefix) {
        for (const key of objects.keys()) if (key.startsWith(prefix)) objects.delete(key);
        for (const key of thumbnails.keys()) if (key.startsWith(prefix)) thumbnails.delete(key);
      },
    },
    {
      store,
      render,
      projectShare: () => Promise.reject(new Error("No Workspace share in this fixture")),
      ...options,
    },
  );
  let days: ExplainerHistoryDays = 7;
  const request = (path: string, method = "GET", input?: object) =>
    handleExplainersRequest(
      new Request(base + path, {
        method,
        ...(input && {
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(input),
        }),
      }),
      {
        list: async () => kernel.list(),
        search: (query) => kernel.search(query),
        thumbnail: (input) => kernel.thumbnail(input, days),
        recordUse: (id) => kernel.recordUse(id),
        delete: (id) => kernel.delete(id),
        recover: (input) => kernel.recover(input),
        publish: (input) => kernel.publish(account, input),
        version: (key) => kernel.version(key, days),
        history: async (id) => kernel.history(id, days),
        restoreVersion: (input) => kernel.restoreVersion(account, input, days),
      },
    );
  return {
    request,
    kernel,
    objects,
    store,
    thumbnails,
    setDays: (value: ExplainerHistoryDays) => {
      days = value;
    },
    alarm: () => kernel.alarm(account),
    dispose: () => store.close(),
  };
}

it("queues new publications at the storage limit and still returns an existing receipt", async () => {
  let remainingBytes = 8;
  const options = { publicationBudget: async () => remainingBytes };
  const { request, dispose } = fixture(undefined, options);
  const html = "<p>字";
  const sourceNote = "Based on the service contract.";
  const input = {
    publishId: "70ba73d4-2b96-4373-9cf6-14d5e5f116c1",
    title: "Example",
    html,
    sourceNote,
  };
  try {
    const first = await request("", "POST", input);
    expect(first.status).toBe(201);
    const receipt: unknown = await first.json();
    remainingBytes = 6;
    const pending = { ...input, publishId: "7808d43b-3c59-423b-8f2a-93ba125234ca" };
    const blocked = await request("", "POST", pending);
    expect(blocked.status).toBe(409);
    expect(await blocked.json()).toMatchObject({ code: "STORAGE_LIMIT_REACHED" });
    expect(await (await request("", "POST", input)).json()).toEqual(receipt);
    expect(await (await request("")).json()).toMatchObject({ bytes: 6 });
    remainingBytes = 12;
    const retried = await request("", "POST", pending);
    expect(retried.status).toBe(201);
    expect(await (await request("")).json()).toMatchObject({ bytes: 12 });
  } finally {
    dispose();
  }
});

it("applies the plan window to both history and access while keeping the latest version", async () => {
  const { request, setDays, dispose } = fixture();
  const html = "<p>Recent body</p>";
  const sourceNote = "Based on the service contract.";
  try {
    vi.setSystemTime(start);
    const { id } = idSchema.parse(
      await (await request("", "POST", { title: "Example", html, sourceNote })).json(),
    );
    vi.setSystemTime(start + 8 * day);
    expect((await request(`/${id}/versions/1`)).status).toBe(200);
    await request("", "POST", { id, title: "Example", html, sourceNote });
    const history = () => request(`/${id}/history`);
    expect(await (await history()).json()).toMatchObject({
      days: 7,
      hidden: 1,
      versions: [{ version: 2 }],
    });
    expect((await request(`/${id}/versions/1`)).status).toBe(404);
    expect((await request(`/${id}/versions/1/restore`, "POST", { latestVersion: 2 })).status).toBe(
      404,
    );
    setDays(90);
    expect(await (await history()).json()).toMatchObject({
      days: 90,
      hidden: 0,
      versions: [{ version: 2 }, { version: 1 }],
    });
    vi.setSystemTime(start + 100 * day);
    expect((await request(`/${id}/versions/1`)).status).toBe(404);
    expect((await request(`/${id}/versions/2`)).status).toBe(200);
    setDays(null);
    expect((await request(`/${id}/versions/1`)).status).toBe(200);
  } finally {
    vi.useRealTimers();
    dispose();
  }
});

it("removes expired page and thumbnail objects while preserving unused Explainers", async () => {
  const { request, objects, alarm, dispose } = fixture();
  const content = { title: "Example", html: "<p>Body</p>", sourceNote: "Based on the reader." };
  try {
    vi.setSystemTime(start);
    const a = idSchema.parse(await (await request("", "POST", content)).json());
    const b = idSchema.parse(await (await request("", "POST", content)).json());
    const thumbnail = `${account}/${a.id}/v1.webp`;
    objects.set(thumbnail, "image");
    const removed = await request(`/${a.id}`, "DELETE");
    expect(removed.status).toBe(200);
    vi.setSystemTime(start + EXPLAINER_RETENTION_MS - 1);
    await alarm();
    expect(objects.has(thumbnail)).toBe(true);
    vi.setSystemTime(start + EXPLAINER_RETENTION_MS);
    expect((await request(`/${a.id}/restore`, "POST", { deletedAt: start })).status).toBe(404);
    await alarm();
    expect([...objects.keys()]).toEqual([expect.stringContaining(b.id)]);
    expect((await request(`/${b.id}/versions/1`)).status).toBe(200);
    const open = await request(`/${b.id}/open`, "POST");
    expect(await open.json()).toMatchObject({
      lastUsedAt: start + EXPLAINER_RETENTION_MS,
      updatedAt: start,
    });
  } finally {
    vi.useRealTimers();
    dispose();
  }
});

it("keeps rendered thumbnails and the phone warning immutable across publication retries", async () => {
  const render = vi.fn<ExplainerRenderer>(async (source) => {
    expect(source).toContain('name="color-scheme" content="only light"');
    expect(source).not.toContain("unsafeAuthoredScript");
    expect(source).toContain("connect-src 'none'");
    return {
      desktop: Uint8Array.of(1, 2, 3).buffer,
      phone: Uint8Array.of(4, 5, 6).buffer,
      text: "Rendered retry guide",
      overflow: true,
    };
  });
  const { request, thumbnails, alarm, dispose } = fixture(render);
  const input = {
    title: "Retry guide",
    html: '<meta name="color-scheme" content="only light"><p>Fallback text</p><script>unsafeAuthoredScript()</script>',
    sourceNote: "Based on the retry guide.",
    publishId: crypto.randomUUID(),
  };
  try {
    vi.setSystemTime(start);
    const published = await request("", "POST", input);
    expect(published.status).toBe(201);
    const receipt = await published.json();
    const { id } = idSchema.parse(receipt);
    expect(receipt).toEqual({
      id,
      version: 1,
      thumbnail: 1,
      warning: "PHONE_HORIZONTAL_OVERFLOW",
    });
    expect(await (await request("", "POST", input)).json()).toEqual(receipt);
    expect(render).toHaveBeenCalledTimes(1);
    const thumbnail = (width: string) => request(`/${id}/versions/1/thumbnail?width=${width}`);
    expect(await (await thumbnail("desktop")).json()).toEqual({ png: "AQID" });
    expect(await (await thumbnail("phone")).json()).toEqual({ png: "BAUG" });
    expect(await (await request("/search?q=rendered")).json()).toMatchObject({
      hits: [{ id, version: 1 }],
    });
    await request(`/${id}`, "DELETE");
    expect((await thumbnail("desktop")).status).toBe(404);
    expect(await (await request("/search?q=rendered")).json()).toEqual({ hits: [] });
    vi.setSystemTime(start + EXPLAINER_RETENTION_MS);
    await alarm();
    expect(thumbnails.size).toBe(0);
  } finally {
    vi.useRealTimers();
    dispose();
  }
});

it("publishes the reviewed document without its private thumbnail", async () => {
  const copies = new Map<string, PublicExplainerCopy>();
  const { request, kernel, dispose } = fixture(
    async () => ({
      desktop: Uint8Array.of(1, 2, 3).buffer,
      phone: new ArrayBuffer(0),
      text: "Private preview",
      overflow: false,
    }),
    {
      publicBucket: {
        get: async (slug) => copies.get(slug),
        put: async (slug, copy) => {
          copies.set(slug, copy);
        },
        delete: async (slug) => {
          copies.delete(slug);
        },
        remove: async (_id, slugs) => {
          for (const slug of slugs) copies.delete(slug);
        },
      },
    },
  );
  try {
    const { id } = idSchema.parse(
      await (
        await request("", "POST", {
          title: "Public guide",
          html: "<p>Approved body</p>",
          sourceNote: "Based on the source.",
        })
      ).json(),
    );
    expect(await (await request(`/${id}/versions/1/thumbnail?width=desktop`)).json()).toEqual({
      png: "AQID",
    });
    const result = await kernel.publicLink(id, { action: "review", author: false });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("Review failed");
    const { token, ...review } = z
      .object({
        token: z.uuid(),
        title: z.string(),
        version: z.number(),
        publishedAt: z.number(),
        html: z.string(),
        byline: z.null(),
      })
      .parse(result.value);
    expect(await kernel.publicLink(id, { action: "approve", token, version: 1 })).toMatchObject({
      ok: true,
    });
    expect([...copies.values()]).toEqual([review]);
  } finally {
    dispose();
  }
});

it("rejects a legacy review and cancels an unverified public projection on alarm", async () => {
  const copies = new Map<string, PublicExplainerCopy>();
  let failWrite = true;
  const { request, kernel, store, alarm, dispose, objects } = fixture(undefined, {
    publicBucket: {
      get: async (slug) => copies.get(slug),
      put: async (slug, copy) => {
        if (failWrite) throw new Error("Public storage unavailable");
        copies.set(slug, copy);
      },
      delete: async (slug) => {
        copies.delete(slug);
      },
      remove: async (_id, slugs) => {
        for (const slug of slugs) copies.delete(slug);
      },
    },
  });
  try {
    vi.setSystemTime(start);
    const input = {
      title: "Public guide",
      html: "<p>Approved body</p>",
      sourceNote: "Based on the source.",
    };
    const { id } = idSchema.parse(await (await request("", "POST", input)).json());
    async function review() {
      const result = await kernel.publicLink(id, { action: "review", author: false });
      if (!result.ok) throw new Error("Review failed");
      return z.object({ token: z.uuid(), version: z.number() }).parse(result.value);
    }
    const legacy = await review();
    store.run("UPDATE explainerpublic_reviews SET preview_digest = ? WHERE id = ?", "legacy", id);
    expect(await kernel.publicLink(id, { action: "approve", ...legacy })).toMatchObject({
      ok: false,
      code: "VERSION_CONFLICT",
    });
    expect(await kernel.publicLink(id, { action: "approve", ...(await review()) })).toMatchObject({
      ok: false,
      code: "STORAGE_UNAVAILABLE",
    });
    const sourceKey = [...objects.keys()][0];
    if (!sourceKey) throw new Error("Missing Explainer version");
    const token = ["ghp", "C".repeat(36)].join("_");
    objects.set(sourceKey, `<!-- ${token} --><p>Approved body</p>`);
    failWrite = false;
    vi.setSystemTime(start + 60_000);
    await alarm();
    expect(copies.size).toBe(0);
    expect(await kernel.publicLink(id)).toMatchObject({ ok: true, value: { link: null } });
    expect(await kernel.publicLink(id, { action: "approve", ...(await review()) })).toMatchObject({
      ok: false,
      code: "PUBLIC_REVIEW_BLOCKED",
    });
    await request("", "POST", { ...input, id });
    expect(await kernel.publicLink(id, { action: "approve", ...(await review()) })).toMatchObject({
      ok: true,
      value: { version: 2 },
    });
  } finally {
    vi.useRealTimers();
    dispose();
  }
});

function deferredSignal() {
  let resolve: () => void = () => {};
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

it.each(["publish", "restore"])(
  "retains the previous Workspace version after a departure during %s",
  async (action) => {
    const preparing = deferredSignal();
    const resume = deferredSignal();
    let blockRender = false;
    let departed = false;
    const retained = vi.fn(async () => undefined);
    const { kernel, request, dispose } = fixture(
      async () => {
        if (blockRender) {
          preparing.resolve();
          await resume.promise;
        }
        return {
          desktop: new ArrayBuffer(0),
          phone: new ArrayBuffer(0),
          text: "Rendered content",
          overflow: false,
        };
      },
      {
        projectShare: async () => undefined,
        workspaceCopies: {
          membership: async () => ({
            role: departed ? null : "member",
            generation: departed ? 1 : 0,
            departureName: departed ? "Former author" : null,
            profileName: "Author",
            ownerId: "workspace-owner",
            deleting: 0,
            deletedAt: null,
          }),
          deliver: retained,
        },
      },
    );
    const input = {
      title: "First version",
      html: "<p>First body</p>",
      sourceNote: "Based on the source.",
    };
    try {
      const { id } = idSchema.parse(await (await request("", "POST", input)).json());
      const workspaceId = crypto.randomUUID();
      expect(await kernel.sharing.update(id, { workspaceId, projectId: null })).toMatchObject({
        workspaceId,
      });
      expect((await request("", "POST", { ...input, id, title: "Second version" })).status).toBe(
        201,
      );
      blockRender = true;
      const publication =
        action === "restore"
          ? request(`/${id}/versions/1/restore`, "POST", { latestVersion: 2 })
          : request("", "POST", { ...input, id, title: "Third version" });
      await preparing.promise;
      departed = true;
      const departure = kernel.sharing.reconcileDeparted(workspaceId);
      resume.resolve();
      expect((await publication).ok).toBe(true);
      await departure;
      expect(retained).toHaveBeenCalledTimes(1);
      expect(retained).toHaveBeenCalledWith(
        expect.objectContaining({ version: 2, title: "Second version" }),
      );
      expect(await (await request(`/${id}/versions/3`)).json()).toMatchObject({ version: 3 });
    } finally {
      resume.resolve();
      dispose();
    }
  },
);

it("keeps one durable public request per Explainer and fences stale decisions", async () => {
  const { request, kernel, dispose } = fixture();
  const draft = { title: "Architecture draft", html: "<p>First</p>", sourceNote: "Code." };
  const actor = { environmentId: "computer", coreId: "core", address: "terminal" };
  try {
    vi.setSystemTime(start);
    const { id } = idSchema.parse(await (await request("", "POST", draft)).json());
    const first = { id, version: 1, requestId: crypto.randomUUID(), actor };
    expect(await kernel.agentAccess.requestPublicLink(first)).toMatchObject({
      ok: true,
      value: first,
    });
    vi.setSystemTime(start + 2 * day);
    expect(kernel.agentAccess.listPublicRequests()).toMatchObject([first]);

    await request("", "POST", { ...draft, id, html: "<p>Second</p>" });
    // Publishing v2 settles the stale pending v1 public request immediately.
    expect(kernel.agentAccess.listPublicRequests()).toEqual([]);
    const second = { ...first, version: 2, requestId: crypto.randomUUID() };
    expect(await kernel.agentAccess.requestPublicLink(second)).toMatchObject({
      ok: true,
      value: second,
    });
    expect(kernel.agentAccess.listPublicRequests()).toMatchObject([second]);
    expect(await kernel.agentAccess.declinePublicRequest(first)).toEqual({
      ok: false,
      code: "VERSION_CONFLICT",
    });
    expect(await kernel.agentAccess.requestPublicLink(first)).toEqual({
      ok: false,
      code: "VERSION_CONFLICT",
    });
    // Restoring v1 as v3 also settles the pending v2 public request.
    expect((await request(`/${id}/versions/1/restore`, "POST", { latestVersion: 2 })).status).toBe(
      201,
    );
    expect(kernel.agentAccess.listPublicRequests()).toEqual([]);
    const third = { ...first, version: 3, requestId: crypto.randomUUID() };
    expect(await kernel.agentAccess.requestPublicLink(third)).toMatchObject({
      ok: true,
      value: third,
    });
    expect(await kernel.agentAccess.declinePublicRequest(third)).toEqual({
      ok: true,
      value: null,
    });
    expect(await kernel.agentAccess.requestPublicLink(third)).toEqual({
      ok: false,
      code: "VERSION_CONFLICT",
    });
    expect(kernel.agentAccess.listPublicRequests()).toEqual([]);
  } finally {
    vi.useRealTimers();
    dispose();
  }
});

it("returns an explicitly referenced version with AI provenance and records each delivered read", async () => {
  const { request, kernel, dispose } = fixture();
  const html = "<p>Architecture draft</p>";
  const commit = "a".repeat(40);
  const actor = {
    kind: "native",
    environmentId: "computer",
    coreId: "core",
    address: "terminal",
    conversationId: "conversation",
  } as const;
  try {
    const { id } = idSchema.parse(
      await (
        await request("", "POST", {
          title: "Architecture draft",
          html,
          sourceNote: "Private notes",
          origin: { repository: { root: "/private/root", commit } },
        })
      ).json(),
    );
    expect(await kernel.agentAccess.readForAgent(id, 2, 7, actor)).toEqual({
      ok: false,
      code: "NOT_FOUND",
    });
    expect(kernel.agentAccess.listReadReceipts(id)).toEqual([]);
    const first = await kernel.agentAccess.readForAgent(id, 1, 7, actor);
    const second = await kernel.agentAccess.readForAgent(id, undefined, 7, actor);
    if (!first.ok || !second.ok) throw new Error("Explainer reads should succeed");
    expect(first.value).toEqual({
      id,
      version: 1,
      title: "Architecture draft",
      html,
      receiptId: expect.any(String),
      provenance: {
        authorship: "ai",
        commit,
        changedFiles: null,
        guidance: "Check the current code before relying on this Explainer.",
      },
    });
    expect(second.value.receiptId).not.toBe(first.value.receiptId);
    expect(kernel.agentAccess.listReadReceipts(id)).toEqual(
      expect.arrayContaining(
        [first, second].map(({ value }) => ({
          id,
          version: 1,
          actor,
          receiptId: value.receiptId,
          readAt: expect.any(Number),
        })),
      ),
    );
  } finally {
    dispose();
  }
});
