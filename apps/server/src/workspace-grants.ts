import type { WorkspaceRosterSnapshot } from "@sigo/workspaces/server";
import { DurableObject } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { z } from "zod";

import { openDatabase } from "./database.ts";
import { changeVerification, reconcileLark } from "./lark-verification.ts";
import { accounts } from "./schema.ts";
import { WorkspaceBarrier } from "./workspace-barrier.ts";
import { disposeRooms } from "./workspace-branch-erasure.ts";
import { fingerprint, WorkspaceGrantLog } from "./workspace-grant-log.ts";
import { changeMemberPause, snapshotOf } from "./workspace-grant-pause.ts";
import {
  installSchema,
  type GrantInstall,
  eligible,
  repairTarget,
  restoreGrants,
  verifiedRepairState,
  repairSchema,
  type GrantRepair,
} from "./workspace-grant-repair.ts";
import {
  beforeSchema,
  digest,
  isBaseline,
  readGrants,
  validChange,
} from "./workspace-grant-state.ts";
import {
  recoverWorkspace,
  type RecoveryBindings,
  type RecoveryCommand,
} from "./workspace-recovery.ts";
import { captureUnderBarrier } from "./workspace-store-capture.ts";

/** A separate namespace survives D1 repair and WorkspaceStore or room point-in-time restore.
 * No public fetch handler. Only the Worker may record an intent or confirm its own result.
 */
export class WorkspaceGrants extends DurableObject<RecoveryBindings> {
  constructor(ctx: DurableObjectState, env: RecoveryBindings) {
    super(ctx, env);
    this.log = new WorkspaceGrantLog(ctx);
    this.barrier = new WorkspaceBarrier(ctx, env, this.log);
  }

  private readonly log: WorkspaceGrantLog;
  private readonly barrier: WorkspaceBarrier;
  capture(id: string) {
    if (this.ctx.id.name !== id) throw new Error("Wrong capture journal");
    return this.barrier.capture(id);
  }

  withFileFence(id: string, apply: Parameters<WorkspaceBarrier["withFileFence"]>[1]) {
    return this.barrier.withFileFence(id, apply);
  }

  preserve(id: string, operationId: string) {
    return this.barrier.preserve(id, operationId);
  }

  repair(id: string, raw: GrantRepair) {
    return this.ctx.blockConcurrencyWhile(async () => {
      const last = await this.log.latest(id, true);
      const input = repairSchema.parse(raw);
      const { operationId, bindingId, recoveryGeneration } = input;
      const token = await digest(JSON.stringify(input));
      const storage = this.ctx.storage;
      const route = await recoverWorkspace(
        storage,
        this.env,
        id,
        { type: "inspect", operationId },
        async () => null,
      );
      if (
        !last ||
        last.state === "null" ||
        route?.bindingId !== bindingId ||
        route.recoveryGeneration !== recoveryGeneration
      )
        throw new Error("Workspace repair unavailable");
      const retry = last.operation === "repair" && last.token === token;
      if (retry && last.event === "commit") {
        const current = await readGrants(this.env.DB, id);
        if (
          route.operationId !== operationId ||
          !current ||
          JSON.stringify(current) !== last.state ||
          !(await eligible(this.env.DB, current))
        )
          throw new Error("Workspace repair superseded");
        return { grantHash: last.hash, rosterVersion: current.rosterVersion };
      }
      const reselect = input.supersedes !== undefined;
      const allowed = reselect
        ? route.operationId === input.supersedes &&
          (route.phase === "frozen" || route.phase === "smoke")
        : route.phase === "open";
      if (!retry && (last.event !== "commit" || last.hash !== input.grantHash || !allowed))
        throw new Error("Workspace proof changed");
      const target = repairTarget(storage.sql, id, last.state, input);
      if (!(await eligible(this.env.DB, target))) throw new Error("Workspace accounts unavailable");
      const event = {
        operation: "repair",
        actor: null,
        subject: JSON.stringify([operationId, input.digest]),
        token,
      };
      if (!retry) await this.log.append(id, last, { ...event, event: "intent", state: last.state });
      const intent = await this.log.latest(id);
      if (!intent || intent.event !== "intent") throw new Error("Missing repair intent");
      const state =
        route.phase === "open"
          ? await restoreGrants(this.env.DB, target, input, route.operationId)
          : await verifiedRepairState(this.env.DB, target);
      const commit = { ...event, event: "commit" as const, state };
      const grantHash = await fingerprint(id, intent.hash, { ...commit, seq: intent.seq + 1 });
      const frozen = await recoverWorkspace(
        storage,
        this.env,
        id,
        {
          type: "freeze",
          operationId,
          bindingId,
          recoveryGeneration,
          supersedes: input.supersedes,
        },
        async () => ({
          hash: grantHash,
          version: target.version,
          deletedAt: target.deletedAt,
          rosterVersion: target.rosterVersion,
        }),
      );
      if (!frozen) throw new Error("Workspace freeze unavailable");
      await this.log.append(id, intent, commit);
      return { grantHash, rosterVersion: target.rosterVersion };
    });
  }

  install(id: string, raw: GrantInstall) {
    return this.ctx.blockConcurrencyWhile(async () => {
      const input = installSchema.parse(raw);
      const last = await this.log.latest(id, true);
      if (
        last?.event !== "commit" ||
        last.operation !== "repair" ||
        last.hash !== input.grantHash ||
        last.subject !== JSON.stringify([input.operationId, input.digest])
      )
        throw new Error("Workspace repair changed");
      const current = await readGrants(this.env.DB, id);
      if (
        !current ||
        JSON.stringify(current) !== last.state ||
        !(await eligible(this.env.DB, current))
      )
        throw new Error("Workspace grants unavailable");
      const candidate = await recoverWorkspace(
        this.ctx.storage,
        this.env,
        id,
        { ...input, type: "candidate" },
        async () => ({
          hash: last.hash,
          version: current.version,
          deletedAt: current.deletedAt,
          rosterVersion: current.rosterVersion,
        }),
      );
      if (!candidate) throw new Error("Workspace candidate unavailable");
      await this.env.WORKSPACE_STORE.getByName(candidate.bindingId).installRecoveryRoster(
        input.operationId,
        input.digest,
        snapshotOf(current),
      );
      await this.ctx.storage.put(
        "installed-grants",
        JSON.stringify([input.operationId, last.hash]),
      );
      return { grantHash: last.hash, rosterVersion: current.rosterVersion };
    });
  }

  // The backup Worker calls back into capture(). Never hold the journal input
  // gate over this RPC. Admissions remain closed until publication succeeds.
  private async baseline(id: string) {
    if (!this.env.WORKSPACE_BACKUPS) return this.env.SIGO_WORKSPACE_ISOLATION !== "1";
    if (await this.ctx.storage.get("verified-baseline")) return true;
    const response = await this.env.WORKSPACE_BACKUPS.fetch("https://backup.internal/baseline", {
      method: "POST",
      body: id,
    });
    if (!response.ok) return false;
    await this.ctx.storage.put("verified-baseline", z.uuid().parse(await response.text()));
    return true;
  }

  async recovery(id: string, command: RecoveryCommand): ReturnType<typeof recoverWorkspace> {
    if (this.ctx.id.name !== id) throw new Error("Wrong recovery journal");
    if ((command.type === "status" || command.type === "admit") && !(await this.baseline(id)))
      return null;
    if (command.type === "admit") await this.barrier.wait();
    return this.ctx.blockConcurrencyWhile(() =>
      recoverWorkspace(this.ctx.storage, this.env, id, command, async () => {
        const last = await this.log.latest(id, true);
        if (last?.event !== "commit") return null;
        const grants = await readGrants(this.env.DB, id);
        if (!grants || JSON.stringify(grants) !== last.state) return null;
        if (!(await eligible(this.env.DB, grants))) return null;
        if (
          (command.type === "switch" || command.type === "open") &&
          (last.operation !== "repair" ||
            (await this.ctx.storage.get("installed-grants")) !==
              JSON.stringify([command.operationId, last.hash]))
        )
          return null;
        if (command.type === "open") {
          const smoke = await captureUnderBarrier(
            this.ctx.storage,
            this.env,
            this.log,
            id,
            Date.now() + 25000,
            { phase: "smoke", operationId: command.operationId },
          );
          if (!smoke || smoke.bindingId !== command.bindingId || smoke.grantHash !== last.hash)
            return null;
        }
        return {
          hash: last.hash,
          deletedAt: grants.deletedAt,
          version: grants.version,
          rosterVersion: grants.rosterVersion,
        };
      }),
    );
  }

  backupCut(id: string, hash?: string, revision = 0) {
    return this.log.backupCut(id, hash, revision);
  }

  async canDispose(id: string, binding: string) {
    if (
      id !== this.ctx.id.name ||
      (binding !== id &&
        !this.ctx.storage.sql
          .exec("SELECT 1 FROM issued_bindings WHERE binding=?", binding)
          .toArray().length)
    )
      return false;
    if (await this.confirmedPurge(id)) return true;
    const current = await this.recovery(id, { type: "status" });
    return (
      (current?.phase === "open" || current?.phase === "smoke") && current.bindingId !== binding
    );
  }

  async disposeBranch(id: string, binding: string) {
    if (!(await this.canDispose(id, binding))) throw new Error("Workspace branch not retired");
    await disposeRooms(this.env, this.ctx.storage.sql, binding);
    await this.env.WORKSPACE_STORE.getByName(binding).disposeRetired();
  }

  async purgeBindings(id: string) {
    if (!(await this.confirmedPurge(id)))
      throw new Error("Missing permanent Workspace purge decision");
    for (const binding of this.log.bindings(id)) {
      // Run retryable purge hooks before sweeping rooms absent from the store's registry.
      await this.env.WORKSPACE_STORE.getByName(binding).notifyWorkspacePurged();
      await disposeRooms(this.env, this.ctx.storage.sql, binding);
    }
  }

  async confirmedPurge(id: string) {
    const last = await this.evidence(id);
    return last?.phase === "commit" && last.operation === "purge" && last.state === "null";
  }

  async roster(id: string): Promise<WorkspaceRosterSnapshot | null> {
    return this.current(id).then((grants) => (grants ? snapshotOf(grants) : null));
  }

  /** Internal verification transition. Retry the same intent across a lost D1 reply. */
  async setMemberPaused(id: string, accountId: string, paused: boolean) {
    const snapshot = await this.ctx.blockConcurrencyWhile(() =>
      changeMemberPause(id, accountId, paused, this.log, this.ctx.storage, this.env),
    );
    if (!snapshot) return false;
    // A roster push calls back into this journal. Release the input gate first.
    const route = await this.recovery(id, { type: "status" });
    if (route?.phase !== "open") throw new Error("Workspace unavailable");
    await this.env.WORKSPACE_STORE.getByName(route.bindingId).pushRoster(snapshot);
    return true;
  }

  async verifyLark(id: string, request: Parameters<typeof changeVerification>[1]) {
    const snapshot = await this.ctx.blockConcurrencyWhile(() =>
      changeVerification(id, request, this.log, this.ctx.storage, this.env),
    );
    if (!snapshot) return false;
    const route = await this.recovery(id, { type: "status" });
    if (route?.phase !== "open") throw new Error("Workspace unavailable");
    await this.env.WORKSPACE_STORE.getByName(route.bindingId).pushRoster(snapshot);
    return true;
  }

  current(id: string) {
    return this.ctx.blockConcurrencyWhile(async () => {
      await reconcileLark(id, this.log, this.env.DB);
      const last = await this.log.latest(id);
      if (last?.event !== "commit" || last.state === "null") return null;
      const grants = await readGrants(this.env.DB, id);
      return JSON.stringify(grants) === last.state ? grants : null;
    });
  }

  evidence(id: string) {
    return this.log.evidence(id);
  }

  // A privileged migration must compare this proposal against independently reviewed records.
  // Never construct a baseline on a read or accept the historical WorkspaceStore roster.
  async proposal(id: string) {
    const state = await readGrants(this.env.DB, id);
    return state ? { state, digest: await digest(JSON.stringify(state)) } : null;
  }

  begin(id: string, operation: string, actor: string | null, subject?: string, observed = "1") {
    return this.ctx.blockConcurrencyWhile(async () => {
      const last = await this.log.latest(id);
      if (
        operation !== "create" &&
        !isBaseline(operation) &&
        operation !== "purge" &&
        operation !== "reviewedRepair"
      ) {
        const route = await recoverWorkspace(
          this.ctx.storage,
          this.env,
          id,
          { type: "status" },
          async () => null,
        );
        if (route?.phase !== "open" || String(route.recoveryGeneration) !== observed) return null;
      }
      if (operation === "purge" && actor) {
        const db = openDatabase(this.env.DB);
        const [account] = await db
          .select({ deleting: accounts.deleting })
          .from(accounts)
          .where(eq(accounts.id, actor));
        if (!account?.deleting) return null;
      }
      if (
        isBaseline(operation) &&
        subject &&
        last?.operation === operation &&
        last.subject === subject &&
        last.seq <= 2
      )
        return last.token;
      if (last?.event === "intent") {
        if (operation !== "purge") return "busy";
        if (
          last.operation === operation &&
          last.actor === actor &&
          last.subject === subject &&
          last.state === JSON.stringify(await readGrants(this.env.DB, id))
        )
          return last.token;
        return null;
      }
      if (last?.state === "null") return null;
      const state = JSON.stringify(await readGrants(this.env.DB, id));
      if (operation === "create" || isBaseline(operation)) {
        if (last || (operation === "create") !== (state === "null")) return null;
      } else if (!last || last.state !== state) return null;
      if (
        actor &&
        operation !== "purge" &&
        state !== "null" &&
        beforeSchema.parse(JSON.parse(state)).members.some((m) => m.accountId === actor && m.paused)
      )
        return null;
      const token = crypto.randomUUID();
      await this.log.append(id, last, {
        event: "intent",
        operation,
        actor,
        subject: subject ?? null,
        token,
        state: last?.state ?? "null",
      });
      return token;
    });
  }

  finish(id: string, token: string, applied = true, reviewedDigest?: string) {
    return this.ctx.blockConcurrencyWhile(async () => {
      const last = await this.log.latest(id);
      if (last?.token !== token) {
        if (
          this.ctx.storage.sql
            .exec("SELECT 1 FROM grant_log WHERE token=? AND event='commit'", token)
            .toArray().length
        )
          return;
        throw new Error("Unknown Workspace grant intent");
      }
      if (last.event === "commit") return;
      if (last.operation === "repair") throw new Error("Resume the approved Workspace repair");
      const grants = await readGrants(this.env.DB, id);
      const { actor, operation, subject } = last;
      const state = JSON.stringify(grants);
      if (isBaseline(operation) || operation === "reviewedRepair") {
        const reviewedGrant =
          operation === "verified-baseline"
            ? z.tuple([z.string(), z.string()]).parse(JSON.parse(subject ?? "null"))[0]
            : subject;
        if (
          !grants ||
          (isBaseline(operation) && reviewedGrant && reviewedGrant !== reviewedDigest) ||
          reviewedDigest !== (await digest(state))
        )
          throw new Error("Unverified Workspace baseline");
      } else if (!applied ? state !== last.state : !validChange(last, grants)) {
        throw new Error("Unexpected Workspace grant change");
      }
      // Persist the floor before exposing a committed departure. Replaying
      // the intent after a crash must not extend the erasure deadline.
      if (operation === "purge" && actor && grants && state !== last.state) {
        const previous = await this.ctx.storage.get<{ seq: number }>("account-erasure");
        if (previous?.seq !== last.seq + 1)
          await this.ctx.storage.put("account-erasure", {
            seq: last.seq + 1,
            decidedAt: Date.now(),
          });
      }
      await this.log.append(id, last, { event: "commit", token, operation, subject, actor, state });
    });
  }
}
