import { z } from "zod";

import { FileInventory, type FileSources } from "./workspace-backup-files.ts";
import { day, verifiedWorkspacePoint, type BackupBindings } from "./workspace-backup.ts";
import { repairWorkspaceFile } from "./workspace-file-archive.ts";
import { canonicalFileKey, fileIdentity } from "./workspace-files.ts";
import { eligible } from "./workspace-grant-repair.ts";
import { beforeSchema, digest, readGrants } from "./workspace-grant-state.ts";
import type { WorkspaceGrants } from "./workspace-grants.ts";
import {
  checkScope,
  envelope,
  identity,
  segment,
  statementSchema,
  type Statement,
} from "./workspace-operator-schema.ts";
import { advance, cutReport } from "./workspace-operator-workflow.ts";
import type { RecoveryBindings } from "./workspace-recovery.ts";

export interface OperatorBindings extends BackupBindings, FileSources, RecoveryBindings {
  SIGO_RELEASE_SHA?: string;
  WORKSPACE_GRANTS: DurableObjectNamespace<WorkspaceGrants>;
  OPERATORS: R2Bucket;
  AUDIT: R2Bucket;
}

async function verify(
  env: OperatorBindings,
  s: Statement,
  body: z.infer<typeof envelope>,
  role: "operator" | "approver",
) {
  const principal = role === "operator" ? s.operator : "approver" in s ? s.approver : null;
  const signature = role === "operator" ? body.signature : body.approval;
  if (!principal || !signature) throw new Error("Missing signature");
  const object = await env.OPERATORS.get([env.ENVIRONMENT, s.workspaceId, principal].join("/"));
  const key = identity.parse(await object?.json());
  if (role === "approver" && s.action === "verified-baseline") {
    if (
      key.role !== "baseline-verifier" ||
      s.candidate !== env.SIGO_RELEASE_SHA ||
      key.statementDigest !== (await digest(body.statement))
    )
      throw new Error("Unverified Workspace enrollment");
  } else if (key.role !== role) throw new Error("Wrong role");
  const publicKey = await crypto.subtle.importKey(
    "jwk",
    { kty: "OKP", crv: "Ed25519", x: key.publicKey },
    "Ed25519",
    true,
    ["verify"],
  );
  if (
    !(await crypto.subtle.verify(
      "Ed25519",
      publicKey,
      Uint8Array.from(atob(signature), (c) => c.charCodeAt(0)),
      new TextEncoder().encode(body.statement),
    ))
  )
    throw new Error("Invalid signature");
  return z.object({ x: z.base64url() }).parse(await crypto.subtle.exportKey("jwk", publicKey)).x;
}

async function authorize(env: OperatorBindings, body: z.infer<typeof envelope>, s: Statement) {
  checkScope(s, env.ENVIRONMENT, Date.now());
  const operator = await verify(env, s, body, "operator");
  if (
    s.action !== "status" &&
    s.action !== "proposal" &&
    (s.approver === s.operator || (await verify(env, s, body, "approver")) === operator)
  )
    throw new Error("Independent approval required");
  if (s.expiresAt <= Date.now()) throw new Error("Expired");
}

async function audit(env: OperatorBindings, event: string, s?: Statement, operationId?: string) {
  const at = Date.now();
  const fields = s
    ? {
        action: s.action,
        workspace: await digest(s.workspaceId),
        operationId: s.operationId,
        incidentId: s.incidentId,
        operator: await digest(s.operator),
        ...("approver" in s && {
          approver: await digest(s.approver),
        }),
        ...("grantDigest" in s && { grantDigest: s.grantDigest }),
        ...(s.action === "verified-baseline" && {
          candidate: s.candidate,
          exportDigest: s.exportDigest,
        }),
        ...("pointDigest" in s && {
          pointDigest: s.pointDigest,
          diffDigest: s.diffDigest,
          generation: s.recoveryGeneration,
          grantHash: s.grantHash,
        }),
        ...("step" in s && {
          step: s.step,
          cutDigest: s.cutDigest,
          acceptSourceLoss: s.acceptSourceLoss,
        }),
        expiresAt: s.expiresAt,
      }
    : {};
  if (
    !(await env.AUDIT.put(
      "events/" + at + "/" + crypto.randomUUID(),
      JSON.stringify({ at, event, environment: env.ENVIRONMENT, operationId, ...fields }),
      { onlyIf: { etagDoesNotMatch: "*" } },
    ))
  )
    throw new Error("Unavailable audit");
}

async function operate(env: OperatorBindings, s: Statement, check: () => Promise<void>) {
  const id = s.workspaceId;
  const journal = env.WORKSPACE_GRANTS.getByName(id);
  if (s.action === "proposal" || s.action === "baseline" || s.action === "verified-baseline") {
    const proposal = await journal.proposal(id);
    if (!proposal || !(await eligible(env.DB, proposal.state)))
      throw new Error("Invalid Workspace grants");
    await check();
    if (s.action === "proposal") return { grantDigest: proposal.digest };
    if (proposal.digest !== s.grantDigest) throw new Error("Reviewed grants changed");
    // A retry may renew signatures, but cannot substitute a different export or operation.
    const subject =
      s.action === "verified-baseline"
        ? JSON.stringify([
            s.grantDigest,
            await digest(
              JSON.stringify([
                s.environment,
                id,
                s.incidentId,
                s.operationId,
                s.operator,
                s.approver,
                s.candidate,
                s.exportDigest,
              ]),
            ),
          ])
        : s.grantDigest;
    const token = await journal.begin(id, s.action, null, subject);
    if (!token || token === "busy") throw new Error("Workspace already certified");
    await check();
    await journal.finish(id, token, true, s.grantDigest);
    return { certified: true };
  }
  const route = await journal.recovery(id, { type: "inspect", operationId: s.operationId });
  if (!route) throw new Error("Unverified route");
  const point = await verifiedWorkspacePoint(env, id, s.pointId);
  const head = await journal.evidence(id);
  if (!head) throw new Error("Missing authority");
  await check();
  const current = beforeSchema.parse(JSON.parse(head.state));
  const diff = {
    grantHash: head.hash,
    pointDigest: point.digest,
    capturedAt: point.capturedAt,
    tables: point.tables,
    roomCount: point.rooms.length,
    fileCount: point.files.length,
    ownerChanged: point.grants.owner !== current.owner,
    changedMembers: point.grants.members.filter(
      (member) =>
        !current.members.some(
          (now) =>
            now.accountId === member.accountId &&
            now.role === member.role &&
            now.paused === member.paused,
        ),
    ).length,
    addedMembers: current.members.filter(
      (now) => !point.grants.members.some((member) => now.accountId === member.accountId),
    ).length,
  };
  const diffDigest = await digest(JSON.stringify(diff));
  if (s.action === "status") {
    const saved = await env.AUDIT.get("operations/" + s.operationId + "/preserved");
    return {
      route,
      ...diff,
      diffDigest,
      ...(saved && (await cutReport(env, point, await saved.json()))),
    };
  }
  if (
    (s.action === "file" ||
      s.action === "view" ||
      (s.step === "freeze" && route.operationId !== s.operationId && head.phase === "commit")) &&
    s.diffDigest !== diffDigest
  )
    throw new Error("Review changed");
  if (point.digest !== s.pointDigest) throw new Error("Point changed");
  if (s.action === "file") {
    await journal.withFileFence(id, async (cut) => {
      if (
        cut.grantHash !== s.grantHash ||
        cut.bindingId !== s.bindingId ||
        cut.recoveryGeneration !== s.recoveryGeneration
      )
        throw new Error("Stale repair");
      const inventory = new FileInventory();
      const store = env.WORKSPACE_STORE.getByName(cut.bindingId);
      for (const table of cut.tables) {
        if (
          ![
            "collab_attachment_refs",
            "collab_revisions",
            "wsx_explainer_copies",
            "wsx_explainer_entries",
          ].includes(table.name)
        )
          continue;
        for (let offset = 0; offset < table.rows;) {
          const rows = await store.readRecoverySlice(cut.pointId, table.name, offset);
          if (rows.length === 0) throw new Error("Incomplete recovery slice");
          inventory.add(id, table.name, rows);
          offset += rows.length;
        }
      }
      const reference = inventory.references(id).find((row) => row.key === s.key);
      if (!reference) throw new Error("File no longer referenced");
      const identity = fileIdentity(canonicalFileKey(s.key, reference.legacyVersion));
      const ref = point.files.find(
        (f) =>
          f.kind === identity.kind &&
          f.logicalId === identity.logicalId &&
          f.version === identity.version &&
          f.variant === identity.variant,
      );
      if (!ref) throw new Error("File missing from point");
      await repairWorkspaceFile(env, {
        ...reference,
        workspaceId: id,
        ref,
        source: ref.kind === "explainer" ? env.EXPLAINER_CONTENT : env.CLOUD_STORAGE,
        authorize: async () => {
          await check();
          return (
            JSON.stringify(await readGrants(env.DB, id)) === head.state &&
            (await eligible(env.DB, cut.grants)) &&
            !(await env.POINTS.head(
              "v1/" + env.ENVIRONMENT + "/" + id + "/" + point.pointId + "/withdrawn",
            ))
          );
        },
      });
    });
    return { repaired: true };
  }
  if (s.action === "view") {
    const rows = (await point.read(s.table, s.offset, s.roomId)).slice(0, VIEWED_ROWS);
    const current = await journal.current(id);
    if (
      (await journal.evidence(id))?.hash !== s.grantHash ||
      JSON.stringify(
        await journal.recovery(id, { type: "inspect", operationId: s.operationId }),
      ) !== JSON.stringify(route)
    )
      throw new Error("Access changed");
    if (
      !current ||
      current.deletedAt !== null ||
      head.hash !== s.grantHash ||
      route.bindingId !== s.bindingId ||
      route.recoveryGeneration !== s.recoveryGeneration
    )
      throw new Error("Access changed");
    await check();
    return { rows };
  }
  return advance(env, s, point, route, check);
}

/** A reviewer sees no more rows than one signed statement asks for. */
const VIEWED_ROWS = 8;
const jobSchema = z.strictObject({ id: segment, bindingId: z.string(), operationId: z.uuid() });
async function retire(env: OperatorBindings, object: R2Object) {
  const { id, bindingId, operationId } = jobSchema.parse(
    await (await env.AUDIT.get(object.key))?.json(),
  );
  await audit(env, "disposing", undefined, operationId);
  const journal = env.WORKSPACE_GRANTS.getByName(id);
  await journal.disposeBranch(id, bindingId);
  await audit(env, "disposed", undefined, operationId);
  await env.AUDIT.delete(object.key);
}

export default {
  async scheduled({ scheduledTime }: ScheduledController, env: OperatorBindings) {
    let failures = 0;
    for (const prefix of ["cleanup/", "events/", "operations/"]) {
      let cursor = "";
      for (;;) {
        const page = await env.AUDIT.list({ prefix, ...(cursor && { cursor }) });
        const expired: string[] = [];
        for (const item of page.objects) {
          const age = scheduledTime - item.uploaded.getTime();
          if (prefix === "cleanup/") {
            // Start an hour early so a failed invocation can retry before the deadline.
            if (age >= 7 * day - 3600000)
              try {
                await retire(env, item);
              } catch {
                failures++;
              }
          } else if (age >= 90 * day) expired.push(item.key);
        }
        if (expired.length) await env.AUDIT.delete(expired);
        if (!page.truncated) break;
        cursor = page.cursor;
      }
    }
    if (failures) throw new Error("Workspace branch cleanup incomplete");
  },
  async fetch(request: Request, env: OperatorBindings) {
    if (request.method !== "POST" || new URL(request.url).pathname !== "/operate") {
      await audit(env, "denied");
      return new Response(null, { status: 404 });
    }
    let s: Statement | undefined;
    try {
      const body = envelope.parse(await request.json());
      const statement = statementSchema.parse(JSON.parse(body.statement));
      const check = () => authorize(env, body, statement);
      await check();
      s = statement;
      await audit(
        env,
        s.action === "status" || s.action === "proposal" ? "authenticated" : "approved",
        s,
      );
      const result = await operate(env, s, check);
      await audit(env, "step" in s ? s.step : "checked", s);
      return Response.json(result, { headers: { "Cache-Control": "no-store" } });
    } catch {
      await audit(env, "denied", s);
      return new Response(null, { status: 403 });
    }
  },
};
