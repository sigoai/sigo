import {
  formatCollabRoomObjectName,
  formatTaskDescriptionRoomId,
  yjsStateToMarkdown,
} from "@sigo/collab/schema";
import { DurableObject } from "cloudflare:workers";
import { z } from "zod";

import { CollabRoom } from "../../src/collab-room.ts";
import { executeCollabTaskMutation } from "../../src/workspace-store-collab.ts";
import { WorkspaceStore } from "../../src/workspace-store.ts";

interface Bindings {
  DRILL_TOKEN?: string;
  WORKSPACE_STORE: DurableObjectNamespace<DrillStore>;
  COLLAB_ROOM: DurableObjectNamespace<DrillRoom>;
  PROBE: DurableObjectNamespace<Probe>;
  GATE: DurableObjectNamespace<DrillGate>;
}
const id = "task";
const accountId = "owner";
const target = "target";
const control = "control";

function check(value: unknown): asserts value {
  if (!value) throw new Error("Drill invariant failed");
}
function roster(workspaceId: string) {
  return {
    workspaceId,
    workspaceKey: "PIT",
    rosterVersion: 1,
    deletedAt: null,
    members: [
      { accountId, role: "owner" as const },
      { accountId: "guest", role: "guest" as const },
    ],
  };
}
async function digest(input: unknown) {
  const hash = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify(input)),
  );
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, "0")).join("");
}

async function clear(storage: DurableObjectStorage) {
  await storage.deleteAlarm();
  await storage.deleteAll();
  await storage.sync();
  check(
    storage.sql
      .exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '_cf_%'")
      .toArray().length === 0 && (await storage.getAlarm()) === null,
  );
}
export class DrillStore extends WorkspaceStore {
  override readonly admitWork = <T>(run: () => Promise<T>): Promise<T> => {
    return run();
  };
  protected override async hasPermanentPurge(id: string) {
    return id !== target && id !== control;
  }
  protected override async verifiedRoster(workspaceId: string) {
    return roster(workspaceId);
  }
  override async syncRosterFromD1(workspaceId: string) {
    await this.pushRoster(roster(workspaceId));
    return true;
  }
  async seed(workspaceId: string) {
    await this.initWorkspace(roster(workspaceId));
    await this.kernel.executeMutation({
      accountId,
      mutationId: "create",
      type: "tasks.create",
      payload: { id, title: "initial" },
    });
  }
  async change(workspaceId: string, title: string, expectedDescriptionMarkdown: string) {
    await this.ensureReady(workspaceId);
    await executeCollabTaskMutation(this.kernel, this.env.COLLAB_ROOM, {
      accountId,
      mutationId: title,
      type: "tasks.update",
      payload: { id, title, descriptionMarkdown: title + " body", expectedDescriptionMarkdown },
    });
  }
  async snapshot(workspaceId: string) {
    await this.ensureReady(workspaceId);
    check(
      this.kernel.getMemberRole(accountId) === "owner" &&
        this.kernel.getMemberRole("guest") === "guest" &&
        !this.kernel.getMemberRole("outsider"),
    );
    const snap = await this.kernel.pull({ accountId, sinceSeq: 0 });
    check(snap.mode === "snapshot");
    const [task] = z
      .tuple([z.object({ id: z.literal(id), title: z.string(), descriptionMarkdown: z.string() })])
      .parse(snap.collections.find((c) => c.collection === "tasks")?.items);
    return { seq: snap.seq, task };
  }

  session = crypto.randomUUID();
  generationId() {
    return this.session;
  }
  mark() {
    return this.ctx.storage.getCurrentBookmark();
  }
  schedule(mark: string) {
    return this.ctx.storage.onNextSessionRestoreBookmark(mark);
  }
  restart() {
    this.ctx.abort("Drill restart");
  }
  cleanup() {
    return clear(this.ctx.storage);
  }
}
export class DrillRoom extends CollabRoom {
  override readonly admitWork = <T>(run: () => Promise<T>): Promise<T> => {
    return run();
  };
  async settle() {
    await this.__unsafe_ensureInitialized();
    await this.snapshots.flushIfDirty(this.now());
    const state = await this.syncOfflineState(accountId, {});
    check(state.ok && state.response.kind === "delta");
    const denied = await this.syncOfflineState("outsider", {});
    check(!denied.ok && denied.code === "not_found");
    return state.response.update;
  }

  session = crypto.randomUUID();
  generationId() {
    return this.session;
  }
  mark() {
    return this.ctx.storage.getCurrentBookmark();
  }
  schedule(mark: string) {
    return this.ctx.storage.onNextSessionRestoreBookmark(mark);
  }
  restart() {
    this.ctx.abort("Drill restart");
  }
  cleanup() {
    return clear(this.ctx.storage);
  }
}

function pair(env: Bindings, name: string) {
  const store = env.WORKSPACE_STORE.getByName(name);
  const room = env.COLLAB_ROOM.getByName(
    formatCollabRoomObjectName(name, formatTaskDescriptionRoomId(id)),
  );
  return { store, room };
}
async function inspect(env: Bindings, name: string, title: string) {
  const { store, room } = pair(env, name);
  const update = await room.settle();
  const body = yjsStateToMarkdown(Uint8Array.from(atob(update), (ch) => ch.charCodeAt(0)));
  const { seq, task } = await store.snapshot(name);
  check(task.title === title && task.descriptionMarkdown === body && body === title + " body");
  return {
    seq,
    digest: await digest({ seq, task, update }),
    permissions: { owner: true, guest: true, outsider: false },
  };
}
async function seed(env: Bindings, name: string, title: string) {
  const { store } = pair(env, name);
  await store.seed(name);
  await store.change(name, title, "");
  return inspect(env, name, title);
}

export class Probe extends DurableObject {
  session = crypto.randomUUID();
  generationId() {
    return this.session;
  }
  mark() {
    return this.ctx.storage.getCurrentBookmark();
  }
  schedule(mark: string) {
    return this.ctx.storage.onNextSessionRestoreBookmark(mark);
  }
  restart() {
    this.ctx.abort("Drill restart");
  }
  cleanup() {
    return clear(this.ctx.storage);
  }

  write(value: string) {
    return this.ctx.storage.put("marker", value);
  }
  read() {
    return this.ctx.storage.get<string>("marker");
  }
}
type Participant = Pick<DurableObjectStub<Probe>, "generationId" | "schedule" | "restart">;

// A successful abort breaks the old stub. Require an independent cold session
// before interpreting any read as the result of the scheduled restore.
async function restore(open: () => Participant, mark: string) {
  const old = open();
  const before = await old.generationId();
  const undo = await old.schedule(mark);
  try {
    await old.restart();
  } catch {
    // Session termination can reject this RPC.
  }
  check((await open().generationId()) !== before);
  return undo;
}
async function probe(env: Bindings, kind: string) {
  const open = () => env.PROBE.getByName(kind);
  await open().write("original");
  const mark = await open().mark();
  await open().cleanup();
  if (kind === "rewrite") await open().write("replacement");
  check((await open().read()) === (kind === "rewrite" ? "replacement" : undefined));
  try {
    await restore(open, mark);
  } catch {
    return { kind, result: "restore failed" };
  }
  const after = await open().read();
  return {
    kind,
    result: after === "original" ? "restored" : after === "replacement" ? "replacement" : "empty",
  };
}

const steps = ["seed", "freeze", "damage", "interrupt", "resume", "undo", "empty", "rewrite"];
type Proof = Awaited<ReturnType<typeof inspect>>;

export class DrillGate extends DurableObject<Bindings> {
  async run(step: string) {
    return this.ctx.blockConcurrencyWhile(async () => {
      const db = this.ctx.storage;
      const phase = await db.get<string>("phase");
      if (step === "cleanup") {
        await db.put("phase", "cleanup");
        for (const name of [target, control]) {
          const { store, room } = pair(this.env, name);
          await room.cleanup();
          await store.cleanup();
        }
        for (const name of ["empty", "rewrite"]) await this.env.PROBE.getByName(name).cleanup();
        await db.deleteAll();
        return Response.json({ cleared: 6 });
      }
      if (step === target || step === control) {
        if (
          !phase ||
          (step === target && !["seed", "resume", "undo", "empty", "rewrite"].includes(phase))
        )
          return new Response(null, { status: 423 });
        return Response.json(
          await inspect(
            this.env,
            step,
            step === target ? (["seed", "resume"].includes(phase) ? "clean" : "broken") : "stable",
          ),
        );
      }
      if (!steps.includes(step) || steps[steps.indexOf(step) - 1] !== phase)
        return new Response(null, { status: 409 });
      await db.put("phase", "locked");
      try {
        const result = await this.advance(step);
        const witness = await inspect(this.env, control, "stable");
        if (step === "seed") await db.put("control", witness.digest);
        else check((await db.get("control")) === witness.digest);
        await db.put("phase", step);
        return Response.json({ phase: step, control: witness, ...result });
      } catch {
        return Response.json(
          { failed: step, action: "Clean up and use a fresh staging Worker." },
          { status: 503 },
        );
      }
    });
  }

  private async advance(step: string) {
    const db = this.ctx.storage;
    const openStore = () => pair(this.env, target).store;
    const openRoom = () => pair(this.env, target).room;
    if (step === "seed") {
      const clean = await seed(this.env, target, "clean");
      await seed(this.env, control, "stable");
      await db.put("clean", clean);
      return { target: clean };
    }
    if (step === "freeze") return { target: "locked" };
    if (step === "damage") {
      const clean = await inspect(this.env, target, "clean");
      check(clean.digest === (await db.get<Proof>("clean"))?.digest);
      const store = await openStore().mark();
      const room = await openRoom().mark();
      await db.put({ store, room });
      await openStore().change(target, "broken", "clean body");
      const broken = await inspect(this.env, target, "broken");
      check(broken.digest !== clean.digest);
      await db.put("broken", broken);
      return { target: broken, point: await digest([store, room]) };
    }
    if (step === "interrupt") {
      const undo = await restore(openStore, await this.bookmark("store"));
      await db.put("undoStore", undo);
      const snapshot = await openStore().snapshot(target);
      check(snapshot.task.title === "clean" && snapshot.task.descriptionMarkdown === "clean body");
      const update = await openRoom().settle();
      check(
        yjsStateToMarkdown(Uint8Array.from(atob(update), (ch) => ch.charCodeAt(0))) ===
          "broken body",
      );
      return { mixed: true, undoStore: await digest(undo) };
    }
    if (step === "resume") {
      const undo = await restore(openRoom, await this.bookmark("room"));
      await db.put("undoRoom", undo);
      const proof = await inspect(this.env, target, "clean");
      check(proof.digest === (await db.get<Proof>("clean"))?.digest);
      return { target: proof, undoRoom: await digest(undo) };
    }
    if (step === "undo") {
      await restore(openStore, await this.bookmark("undoStore"));
      await restore(openRoom, await this.bookmark("undoRoom"));
      const proof = await inspect(this.env, target, "broken");
      check(proof.digest === (await db.get<Proof>("broken"))?.digest);
      return { target: proof };
    }
    return probe(this.env, step);
  }
  private async bookmark(key: string) {
    const mark = await this.ctx.storage.get<string>(key);
    check(mark);
    return mark;
  }
}

export default {
  async fetch(request: Request, env: Bindings) {
    const key = env.DRILL_TOKEN;
    if (!key || key.length < 32 || request.headers.get("authorization") !== "Bearer " + key)
      return new Response(null, { status: 403 });
    if (request.method !== "POST") return new Response(null, { status: 405 });
    return env.GATE.getByName("drill").run(new URL(request.url).pathname.slice(1));
  },
};
