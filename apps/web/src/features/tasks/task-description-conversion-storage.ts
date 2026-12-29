import { descriptionConversionSourceSchema } from "@sigo/collab/schema";
import { createTaskBatchItemSchema, MAX_CREATE_TASK_BATCH_SIZE } from "@sigo/tasks/contract";
import { z } from "zod";

const storagePrefix = "sigo:task-description-conversion:v1:";
const localChange = new EventTarget();
const phaseSchema = z.enum([
  "create",
  "replace",
  "undo",
  "replaced",
  "source_conflict",
  "rejected",
]);
const intentSchema = z.object({
  id: z.string(),
  taskId: z.string(),
  recoveryGeneration: z.int().positive().optional(),
  at: z.number(),
  phase: phaseSchema,
  create: z
    .object({
      source: descriptionConversionSourceSchema,
      tasks: z.array(createTaskBatchItemSchema).min(1).max(MAX_CREATE_TASK_BATCH_SIZE),
    })
    .optional(),
  winner: z.string().optional(),
  taskIds: z.array(z.string()).max(MAX_CREATE_TASK_BATCH_SIZE).optional(),
  canUndo: z.boolean().optional(),
  message: z.string().optional(),
});

export type TaskDescriptionConversionIntent = z.infer<typeof intentSchema>;

function conversionPrefix(serviceOrigin: string, workspaceId?: string): string {
  const origin = `${storagePrefix}${encodeURIComponent(serviceOrigin)}:`;
  return workspaceId === undefined ? origin : `${origin}${encodeURIComponent(workspaceId)}:`;
}

export function descriptionConversionScope(
  serviceOrigin: string,
  workspaceId: string,
  accountId: string,
): string {
  return `${conversionPrefix(serviceOrigin, workspaceId)}${encodeURIComponent(accountId)}:`;
}

function matchingKeys(prefix: string): string[] {
  const keys: string[] = [];
  for (let index = 0; index < localStorage.length; index += 1) {
    const key = localStorage.key(index);
    if (key?.startsWith(prefix)) keys.push(key);
  }
  return keys;
}

export function readDescriptionConversionIntent(
  scope: string,
  id: string,
): TaskDescriptionConversionIntent | null {
  try {
    const raw = localStorage.getItem(scope + id);
    if (!raw) return null;
    const parsed = intentSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function listDescriptionConversionIntents(
  scope: string,
): readonly TaskDescriptionConversionIntent[] {
  try {
    return matchingKeys(scope).flatMap(
      (key) => readDescriptionConversionIntent(scope, key.slice(scope.length)) ?? [],
    );
  } catch {
    return [];
  }
}

export function saveDescriptionConversionIntent(
  scope: string,
  intent: TaskDescriptionConversionIntent,
): void {
  localStorage.setItem(scope + intent.id, JSON.stringify(intent));
  localChange.dispatchEvent(new Event("change"));
}

export function removeDescriptionConversionIntent(scope: string, id: string): void {
  localStorage.removeItem(scope + id);
  localChange.dispatchEvent(new Event("change"));
}

export function subscribeDescriptionConversions(scope: string, callback: () => void): () => void {
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key.startsWith(scope)) callback();
  };
  localChange.addEventListener("change", callback);
  window.addEventListener("storage", onStorage);
  return () => {
    localChange.removeEventListener("change", callback);
    window.removeEventListener("storage", onStorage);
  };
}

export function clearDescriptionConversionIntents(
  serviceOrigin: string,
  workspaceId?: string,
): void {
  try {
    for (const key of matchingKeys(conversionPrefix(serviceOrigin, workspaceId))) {
      localStorage.removeItem(key);
    }
    localChange.dispatchEvent(new Event("change"));
  } catch {
    // Storage may be disabled or unavailable during sign-out.
  }
}
