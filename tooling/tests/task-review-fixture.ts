import { randomUUID } from "node:crypto";

import { expect, type Page } from "@playwright/test";
import { z } from "zod";

import { createEnvironment, link } from "../../apps/server/test/environments.ts";
import {
  CREATE_TASK_MUTATION,
  DECIDE_TASK_DELIVERY_MUTATION,
  DELIVER_TASK_MUTATION,
  GET_TASK_CONTEXT_QUERY,
  START_TASK_WORK_MUTATION,
  taskContextSchema,
  UPDATE_TASK_MUTATION,
} from "../../contexts/tasks/src/contract.ts";
import { solidPng } from "./clipboard-image-fixture.ts";
import type { ProjectAcceptance } from "./project-acceptance-fixture.ts";

// Results of agents for the specs of a review, and the parts of the page that show them.

export const COMPUTER = "MacBook Pro";
export const ITEMS = [
  "The pay window opens within 300 ms in Safari 17",
  "Chrome and Firefox behave as before",
  "VoiceOver reads the button label and the price",
] as const;
const ABOUT =
  "The pay button on the checkout page does not respond to clicks in Safari 17. Customers on Safari cannot pay.";
const checklist = (items: readonly string[]) => items.map((item) => `- [ ] ${item}`).join("\n");

export const REPORT = {
  summary:
    "The pay window opens as soon as the button is pressed. The click was lost while the address form closed, so the button now listens to `pointerup`.",
  findings: [
    { item: ITEMS[0], finding: "met", note: "120 ms at most in 20 tries." },
    { item: ITEMS[1], finding: "met", note: "" },
    { item: ITEMS[2], finding: "not_verified", note: "No device with VoiceOver was at hand." },
  ],
  checks: [
    { name: "pnpm test --project web", result: "passed" },
    { name: "ci-ok", result: "passed", url: "https://ci.example.test/runs/7" },
  ],
  pullRequest: "https://github.com/acme/checkout/pull/10812",
  files: [] as object[],
  source: {
    kind: "recorded",
    branch: "fix/safari-pay",
    commit: "3f9c2ab".padEnd(40, "0"),
    uncommitted: false,
    files: [
      { path: "src/pay/pay-button.tsx", kind: "modified", added: 38, removed: 12 },
      { path: "src/pay/pay-window.ts", kind: "modified", added: 21, removed: 9 },
      { path: "src/address/address-form.tsx", kind: "modified", added: 4, removed: 17 },
      { path: "tests/pay-button.safari.spec.ts", kind: "added", added: 61 },
      { path: "tests/pay-button.chrome.spec.ts", kind: "added", added: 18 },
      { path: "docs/pay-window.png", kind: "added" },
    ],
    totalFiles: 6,
    added: 142,
    removed: 38,
  },
};

export const result = (page: Page) => page.getByRole("region", { name: /^Result/ });
export const step = (page: Page, name: string | RegExp) =>
  page.getByRole("region", { name, exact: true });
export const card = (page: Page) => page.locator('[data-slot="task-review-card"]');
export const field = (page: Page, revision: number) =>
  page.getByRole("textbox", { name: `What should change in r${String(revision)}?` });

/** A card that just came takes no key and no press. */
export const settled = (page: Page) =>
  expect(card(page).locator("button[aria-disabled]")).toHaveCount(0);

/** Pictures that are larger than any window of the specs, in one direction or the other. */
export const WIDE = { width: 3200, height: 800 } as const;
export const TALL = { width: 800, height: 3200 } as const;
export const largePicture = (width: number, height: number) => solidPng(width, height);

/** What the page tells about the picture in the viewer. An expression, because the Desktop app takes only text. */
export const PICTURE_IN_VIEWER = `(() => {
  const picture = document.querySelector('[role="dialog"] img');
  if (!picture || !picture.complete) return null;
  const { width, height } = picture.getBoundingClientRect();
  const room = picture.parentElement.getBoundingClientRect();
  return {
    natural: { width: picture.naturalWidth, height: picture.naturalHeight },
    shown: { width, height },
    room: { width: room.width, height: room.height },
  };
})()`;
const sizeSchema = z.object({ width: z.number(), height: z.number() });
const pictureSchema = z.object({ natural: sizeSchema, shown: sizeSchema, room: sizeSchema });

/** The whole picture is in sight, in its own proportions, and as large as the room lets it be. */
export async function expectPictureFits(
  read: () => Promise<unknown>,
  size: { readonly width: number; readonly height: number },
) {
  await expect(async () => {
    const { natural, shown, room } = pictureSchema.parse(await read());
    expect(natural).toEqual(size);
    const scale = Math.min(1, room.width / size.width, room.height / size.height);
    expect(Math.abs(shown.width - size.width * scale)).toBeLessThan(1);
    expect(Math.abs(shown.height - size.height * scale)).toBeLessThan(1);
  }).toPass({ timeout: 10_000 });
}

/** The Service as the agents of the owner use it. */
export async function deliveries(
  fixture: Pick<ProjectAcceptance, "service" | "owner"> & {
    readonly client: Pick<ProjectAcceptance["client"], "mutate" | "query">;
    readonly workspace: Pick<ProjectAcceptance["workspace"], "id">;
  },
) {
  const { client, service, owner, workspace } = fixture;
  const computer = createEnvironment();
  expect((await link(service, owner, computer, COMPUTER)).status).toBe(200);
  const send = (type: string, payload: object, mutationId: string = randomUUID()) =>
    client.mutate({ type, payload, mutationId });
  const create = (
    id: string,
    title: string,
    items: readonly string[] = ITEMS,
    parentTaskId: string | null = null,
    about: string = ABOUT,
  ) =>
    send(CREATE_TASK_MUTATION, {
      id,
      title,
      // As the CLI writes it. The page has a room for it otherwise.
      descriptionSource: "markdown",
      descriptionMarkdown: items.length > 0 ? `${about}\n\n${checklist(items)}` : about,
      priority: "high",
      parentTaskId,
      assignee: { kind: "member", accountId: owner.accountId },
    });
  const start = async (taskId: string) => {
    const workId = randomUUID();
    await send(
      START_TASK_WORK_MUTATION,
      { taskId, environmentId: computer.id, agentName: "Claude Code", startedAt: Date.now() },
      workId,
    );
    return workId;
  };
  const deliver = async (taskId: string, report: object = {}, begun?: string) => {
    const workId = begun ?? (await start(taskId));
    await send(DELIVER_TASK_MUTATION, {
      taskId,
      workId,
      environmentId: computer.id,
      ...REPORT,
      ...report,
    });
  };
  const decide = (taskId: string, revision: number, feedback: string) =>
    send(DECIDE_TASK_DELIVERY_MUTATION, {
      taskId,
      revision,
      decision: "changes_requested",
      feedback,
    });
  const assign = (id: string, accountId: string | null) =>
    send(UPDATE_TASK_MUTATION, {
      id,
      assignee: accountId ? { kind: "member", accountId } : null,
    });
  const upload = async (name: string, contentType: string, content: Buffer) => {
    const id = randomUUID();
    const url = new URL(`/v1/workspaces/${workspace.id}/attachments/${id}`, service.origin);
    const response = await fetch(url, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${owner.sessionToken}`,
        "Content-Type": contentType,
        "X-Filename": name,
      },
      body: new Uint8Array(content),
    });
    expect(response.status).toBeLessThan(300);
    return { id, name, contentType, size: content.length };
  };
  const task = async (taskId: string) =>
    taskContextSchema.parse(
      (await client.query({ type: GET_TASK_CONTEXT_QUERY, payload: { taskId } })).result,
    ).task;
  return { create, start, deliver, decide, assign, upload, task };
}

/** A picture and a short recording that this browser can show. */
export async function shots(page: Page) {
  await page.setContent(
    '<body style="margin:0;padding:24px;font:600 20px sans-serif">Checkout<p style="font:16px sans-serif">Total 24.00</p><button style="font:16px sans-serif;padding:12px 32px">Pay</button>',
  );
  const picture = await page.screenshot({ clip: { x: 0, y: 0, width: 480, height: 280 } });
  const record = () =>
    page.evaluate(async () => {
      const canvas = Object.assign(document.createElement("canvas"), { width: 320, height: 180 });
      const context = canvas.getContext("2d");
      const recorder = new MediaRecorder(canvas.captureStream(20), { mimeType: "video/webm" });
      const parts: Blob[] = [];
      recorder.addEventListener("dataavailable", ({ data }) => parts.push(data));
      const stopped = new Promise((done) => recorder.addEventListener("stop", done));
      recorder.start();
      for (let frame = 0; frame < 12; frame += 1) {
        if (context) context.fillStyle = `hsl(${String(frame * 30)} 60% 60%)`;
        context?.fillRect(0, 0, 320, 180);
        await new Promise((next) => setTimeout(next, 50));
      }
      recorder.stop();
      await stopped;
      return [...new Uint8Array(await new Blob(parts).arrayBuffer())];
    });
  // A busy computer can record no frame at all, and such a file plays nowhere.
  let recording = Buffer.from(await record());
  for (let again = 0; again < 5 && recording.length < 1000; again += 1)
    recording = Buffer.from(await record());
  expect(recording.length).toBeGreaterThan(1000);
  return { picture, recording };
}
