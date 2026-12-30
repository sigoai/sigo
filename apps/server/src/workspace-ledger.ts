import { z } from "zod";
export const routeSchema = z.strictObject({
  workspaceId: z.string(),
  bindingId: z.string(),
  recoveryGeneration: z.int().positive(),
  operationId: z.uuid().nullable(),
  phase: z.enum(["open", "freezing", "frozen", "smoke"]),
});
export type WorkspaceRoute = Readonly<z.infer<typeof routeSchema>>;
export function initialRoute(id: string): WorkspaceRoute {
  return {
    workspaceId: id,
    bindingId: id,
    recoveryGeneration: 1,
    operationId: null,
    phase: "open",
  };
}

const ledgerSchema = z.strictObject({
  route: routeSchema,
  pending: routeSchema.optional(),
  grantHash: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  candidate: z.string().optional(),
  candidateGeneration: z.int().positive().optional(),
  taskNumberLimit: z.int().nonnegative(),
  taskNumberReservation: z
    .strictObject({ bindingId: z.string(), floor: z.int().nonnegative() })
    .optional(),
});

export function parseLedger(id: string, raw: unknown, issued: (binding: string) => boolean) {
  const ledger = ledgerSchema.parse(raw);
  const {
    route,
    pending,
    candidate,
    candidateGeneration,
    grantHash,
    taskNumberLimit,
    taskNumberReservation: reservation,
  } = ledger;
  const replacement = (binding: string) =>
    binding.startsWith(id + "~") &&
    z.uuid().safeParse(binding.slice(id.length + 1)).success &&
    issued(binding);
  const valid = (r: WorkspaceRoute) =>
    r.workspaceId === id &&
    (r.recoveryGeneration === 1
      ? r.bindingId === id && r.phase !== "smoke"
      : replacement(r.bindingId)) &&
    (r.operationId === null) === (r.phase === "open" && r.recoveryGeneration === 1);
  if (
    !valid(route) ||
    (reservation &&
      ((reservation.bindingId !== id && !replacement(reservation.bindingId)) ||
        reservation.floor + 1024 > taskNumberLimit))
  )
    throw new Error("Invalid Workspace ledger");
  const preparing = pending?.phase === "freezing";
  const needsCandidate = preparing || route.operationId !== null;
  const installed = !preparing && (route.phase === "open" || route.phase === "smoke");
  if (
    needsCandidate
      ? !grantHash ||
        !candidate ||
        !replacement(candidate) ||
        !candidateGeneration ||
        (installed
          ? candidate !== route.bindingId || candidateGeneration !== route.recoveryGeneration
          : candidate === route.bindingId || candidateGeneration <= route.recoveryGeneration)
      : candidate !== undefined || candidateGeneration !== undefined || grantHash !== undefined
  )
    throw new Error("Invalid Workspace candidate");
  if (pending) {
    const same =
      pending.bindingId === route.bindingId &&
      pending.recoveryGeneration === route.recoveryGeneration;
    const next = preparing
      ? route.phase !== "freezing" && same && pending.operationId !== route.operationId
      : pending.operationId === route.operationId &&
        ((route.phase === "freezing" && pending.phase === "frozen" && same) ||
          (route.phase === "frozen" &&
            pending.phase === "smoke" &&
            pending.bindingId === candidate &&
            pending.recoveryGeneration === candidateGeneration) ||
          (route.phase === "smoke" && pending.phase === "open" && same));
    if (!valid(pending) || !next) throw new Error("Invalid pending Workspace route");
  }
  return ledger;
}
