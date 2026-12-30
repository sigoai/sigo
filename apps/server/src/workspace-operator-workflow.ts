import { z } from "zod";

import {
  day,
  publishWorkspacePoint,
  verifiedWorkspacePoint,
  type VerifiedWorkspacePoint,
} from "./workspace-backup.ts";
import { digest } from "./workspace-grant-state.ts";
import type { Change } from "./workspace-operator-schema.ts";
import type { OperatorBindings } from "./workspace-operator.ts";
import { rebuildWorkspaceCandidate } from "./workspace-rebuild.ts";
import { writeRecoveryNotice } from "./workspace-recovery-notice.ts";
import type { WorkspaceRoute } from "./workspace-recovery.ts";

const immutable = { onlyIf: { etagDoesNotMatch: "*" } };
const loss = z.strictObject({
  sourceLoss: z.literal("missing-room"),
  workspaceId: z.string(),
  operationId: z.uuid(),
  bindingId: z.string(),
  recoveryGeneration: z.int().positive(),
});
const receipt = z.object({ pointId: z.uuid(), digest: z.string() });

async function preserve(env: OperatorBindings, s: Change, key: string) {
  const id = s.workspaceId;
  if (!(await env.AUDIT.head(key))) {
    const journal = env.WORKSPACE_GRANTS.getByName(id);
    const erasure = await journal.backupCut(id);
    if (erasure) await env.WORKSPACE_STORE.getByName(s.bindingId).scrubAccounts(id);
    const cut = await journal.preserve(id, s.operationId);
    if (cut && "sourceLoss" in cut) {
      if (s.action !== "switch") throw new Error("Preserve intervening edits before undo");
      const { workspaceId, operationId, bindingId, recoveryGeneration } = s;
      await env.AUDIT.put(
        key,
        JSON.stringify(
          loss.parse({ ...cut, workspaceId, operationId, bindingId, recoveryGeneration }),
        ),
        immutable,
      );
      return;
    }
    if (!cut || cut.bindingId !== s.bindingId) throw new Error("Unverified source");
    const saved = await publishWorkspacePoint(
      env,
      erasure ? { ...cut, redactedThrough: erasure.seq } : cut,
      (name, offset, roomId) => {
        const object = roomId
          ? env.COLLAB_ROOM.getByName(cut.bindingId + "/" + roomId)
          : env.WORKSPACE_STORE.getByName(cut.bindingId);
        return object.readRecoverySlice(cut.pointId, name, offset);
      },
    );
    await env.AUDIT.put(key, JSON.stringify(receipt.parse(saved)), immutable);
  }
}

export async function cutReport(
  env: OperatorBindings,
  point: VerifiedWorkspacePoint,
  raw: unknown,
) {
  const missing = loss.safeParse(raw);
  if (missing.success) {
    if (missing.data.workspaceId !== point.workspaceId) throw new Error("Wrong source");
    const changes = { ...missing.data, undoAvailable: false, targetDigest: point.digest };
    return {
      sourceLoss: changes.sourceLoss,
      undoAvailable: false,
      cutDigest: await digest(JSON.stringify(changes)),
    };
  }
  const proof = receipt.parse(raw);
  const source = await verifiedWorkspacePoint(env, point.workspaceId, proof.pointId);
  if (source.digest !== proof.digest || source.phase !== "frozen")
    throw new Error("Preservation failed");
  const changes = {
    preserved: source.pointId,
    sourceDigest: source.digest,
    targetDigest: point.digest,
    sourceGrantHash: source.grantHash,
    sourceAt: source.capturedAt,
    rowDelta: point.tables.map((table) => ({
      name: table.name,
      delta: table.rows - (source.tables.find((row) => row.name === table.name)?.rows ?? 0),
    })),
    roomDelta: point.rooms.length - source.rooms.length,
    fileDelta: point.files.length - source.files.length,
  };
  return { ...changes, cutDigest: await digest(JSON.stringify(changes)) };
}

export async function advance(
  env: OperatorBindings,
  s: Change,
  point: VerifiedWorkspacePoint,
  route: WorkspaceRoute,
  check: () => Promise<void>,
) {
  const { step, issuedAt, expiresAt, cutDigest, acceptSourceLoss, ...intent } = s;
  const { workspaceId: id, operationId, bindingId, recoveryGeneration } = s;
  const stamp = { operationId, bindingId, recoveryGeneration };
  const root = "operations/" + operationId + "/";
  const fingerprint = await digest(JSON.stringify(intent));
  const journal = env.WORKSPACE_GRANTS.getByName(id);
  const claim = root + "claim";
  if ((s.action === "reselect") !== (s.supersedes !== undefined))
    throw new Error("Wrong operation");
  if (s.action === "undo" && Date.now() - point.capturedAt >= 7 * day)
    throw new Error("Expired undo");
  const starting =
    step === "freeze" && route.bindingId === bindingId && route.operationId !== operationId;
  if (starting) await env.AUDIT.put(claim, fingerprint, immutable);
  if ((await (await env.AUDIT.get(claim))?.text()) !== fingerprint || expiresAt <= issuedAt)
    throw new Error("Conflicting operation");
  if (starting) {
    if (s.supersedes) {
      if (
        route.operationId !== s.supersedes ||
        (route.phase !== "smoke" && route.phase !== "frozen")
      )
        throw new Error("Wrong attempt");
      const previous = "operations/" + s.supersedes + "/";
      const prior = z.coerce
        .number()
        .int()
        .parse(await (await env.AUDIT.get(previous + "target"))?.text());
      if (point.capturedAt >= prior) throw new Error("Select an earlier point");
      const saved = z
        .union([loss, receipt])
        .parse(await (await env.AUDIT.get(previous + "preserved"))?.json());
      await cutReport(env, point, saved);
      await env.AUDIT.put(root + "preserved", JSON.stringify(saved), immutable);
      if (route.phase === "frozen" && "candidateBinding" in route) {
        const abandoned = z.string().parse(route.candidateBinding);
        await env.AUDIT.put(
          "cleanup/abandoned-" + operationId,
          JSON.stringify({ id, bindingId: abandoned, operationId }),
          immutable,
        );
      }
    } else if (route.phase !== "open") throw new Error("Reapproval required");
    if (s.action === "undo") {
      if (!route.operationId || point.phase !== "frozen") throw new Error("Undo unavailable");
      const prior = receipt.parse(
        await (await env.AUDIT.get("operations/" + route.operationId + "/preserved"))?.json(),
      );
      if (prior.pointId !== point.pointId || prior.digest !== point.digest)
        throw new Error("Undo source changed");
    }
    if (point.phase === "frozen" && s.action !== "undo") throw new Error("Undo approval required");
  }
  const key = root + "preserved";
  if (step === "build" || step === "switch" || step === "open") {
    const report = await cutReport(env, point, await (await env.AUDIT.get(key))?.json());
    if (
      report.cutDigest !== cutDigest ||
      "sourceLoss" in report !== Boolean(acceptSourceLoss) ||
      (s.action === "undo" && acceptSourceLoss)
    )
      throw new Error("Review the frozen changes");
  }
  if (route.operationId === operationId && route.recoveryGeneration > recoveryGeneration) {
    if (step === "switch" || (step === "open" && route.phase === "open")) return route;
    if (step !== "open" || route.phase !== "smoke") throw new Error("Unexpected phase");
  } else if (route.bindingId !== bindingId || route.recoveryGeneration !== recoveryGeneration)
    throw new Error("Stale approval");
  const repair = async () => {
    await check();
    return journal.repair(id, {
      ...stamp,
      grantHash: s.grantHash,
      pointGrantHash: point.grantHash,
      pointGrants: point.grants,
      digest: point.digest,
      registry: point.registry,
      supersedes: s.supersedes,
    });
  };
  const notice = async () => {
    const started = await env.AUDIT.head(root + "freeze");
    if (!started) throw new Error("Missing freeze receipt");
    const active = await journal.recovery(id, { type: "inspect", operationId });
    if (!active || active.operationId !== operationId || !("candidateGeneration" in active))
      throw new Error("Wrong operation");
    await writeRecoveryNotice(env.DB, {
      workspaceId: id,
      operationId,
      recoveryGeneration: active.candidateGeneration,
      pointAt: point.capturedAt,
      frozenAt: started.uploaded.getTime(),
      updatedAt: Date.now(),
    });
  };
  if (step === "freeze") {
    await repair();
    await env.AUDIT.put(root + "target", String(point.capturedAt), immutable);
    await env.AUDIT.put(root + "freeze", "1", immutable);
    await notice();
    return journal.recovery(id, { type: "status" });
  }
  if (route.operationId !== operationId) throw new Error("Wrong attempt");
  await notice();
  if (step === "open") {
    await check();
    const opened = await journal.recovery(id, {
      type: "open",
      expiresAt,
      operationId,
      bindingId: route.bindingId,
      recoveryGeneration: route.recoveryGeneration,
    });
    if (!opened) throw new Error("Smoke check failed");
    return opened;
  }
  const { grantHash } = await repair();
  if (step === "seal") {
    const sealed = await journal.recovery(id, { ...stamp, type: "freeze" });
    if (!sealed) throw new Error("Failed to seal");
    return sealed;
  }
  if (route.phase !== "frozen") throw new Error("Pending writers");
  if (step === "preserve") {
    await preserve(env, s, key);
    return { ...route, ...(await cutReport(env, point, await (await env.AUDIT.get(key))?.json())) };
  }
  if (step === "build") {
    await check();
    await rebuildWorkspaceCandidate(env, point, route);
    await check();
    await journal.install(id, { ...stamp, grantHash, digest: point.digest });
    return route;
  }
  await env.AUDIT.put(
    "cleanup/" + operationId,
    JSON.stringify({ id, bindingId, operationId }),
    immutable,
  );
  await check();
  const switched = await journal.recovery(id, { ...stamp, type: "switch", expiresAt });
  if (!switched) throw new Error("Failed to switch");
  return switched;
}
