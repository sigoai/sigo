import { EXPLAINER_RETENTION_MS, type ExplainerHistoryDays } from "@sigo/explainers/contract";
import { ExplainerKernel, handleExplainersRequest } from "@sigo/explainers/server";
import { openNodeSqliteStore } from "@sigo/sqlite-store";
import { expect, it, vi } from "vitest";
import { z } from "zod";

const base = "https://service.test/v1/explainers";
const account = "test-account";
const day = 24 * 60 * 60 * 1000;
const start = Date.UTC(2026, 11, 1);
const idSchema = z.object({ id: z.uuid() });

function fixture() {
  const store = openNodeSqliteStore(":memory:");
  const objects = new Map<string, string>();
  const kernel = new ExplainerKernel(
    {
      async put(key, data) {
        objects.set(key, new TextDecoder().decode(data));
      },
      async get(key) {
        return objects.get(key);
      },
      async delete(keys) {
        for (const key of keys) objects.delete(key);
      },
      async purgePrefix(prefix) {
        for (const key of objects.keys()) if (key.startsWith(prefix)) objects.delete(key);
      },
    },
    { store, projectShare: () => Promise.reject(new Error("No Workspace share in this fixture")) },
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
    objects,
    setDays: (value: ExplainerHistoryDays) => {
      days = value;
    },
    alarm: () => kernel.alarm(account),
    dispose: () => store.close(),
  };
}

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
