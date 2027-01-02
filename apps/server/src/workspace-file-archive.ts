import {
  canonicalFileKey,
  fileDigest,
  fileIdentity,
  workspaceFileSchema,
  type WorkspaceFile,
} from "./workspace-files.ts";

export interface ArchiveBindings {
  FILES: R2Bucket;
  ENVIRONMENT: string;
}

// A rejected storage request supplies no evidence that the stored object is damaged.
// Only wrap I/O here. Missing objects and invalid contents remain verification failures.
export class ArchiveReadFailure extends Error {}

// Keep retries local to one storage operation. The next attempt reads a new
// response body, and writes use the same immutable key and condition.
export const PARALLEL_READS = 6;
export async function retryArchiveIO<T>(request: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await request();
    } catch (error) {
      if (attempt >= 3 || !(error instanceof Error) || !error.message.endsWith("(10001)"))
        throw error;
      await new Promise((resolve) => setTimeout(resolve, 250 * 2 ** attempt));
    }
  }
}

export async function readArchive<T>(request: () => Promise<T>): Promise<T> {
  try {
    return await retryArchiveIO(request);
  } catch (cause) {
    throw new ArchiveReadFailure("Workspace backup storage unavailable", { cause });
  }
}

function receiptPath(ref: Omit<WorkspaceFile, "digest" | "byteLength">) {
  return (
    "v1/" +
    ref.environment +
    "/" +
    ref.workspaceId +
    "/refs/" +
    [ref.kind, ref.logicalId, ref.version, ref.variant].join("/")
  );
}

function paths(ref: WorkspaceFile) {
  const prefix = "v1/" + ref.environment + "/" + ref.workspaceId + "/";
  return {
    blob: prefix + "bytes/" + ref.digest,
    receipt: receiptPath(ref),
  };
}

async function readBytes(bucket: R2Bucket, ref: WorkspaceFile) {
  const bytes = await readArchive(async () => {
    const object = await bucket.get(paths(ref).blob);
    return object?.size === ref.byteLength ? object.arrayBuffer() : null;
  });
  if (!bytes) throw new Error("Invalid backup length");
  if ((await fileDigest(bytes)) !== ref.digest) throw new Error("Invalid backup digest");
  return bytes;
}

function sealKey(env: ArchiveBindings, workspaceId: string) {
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(workspaceId)) throw new Error("Invalid Workspace scope");
  return `sealed/v1/${env.ENVIRONMENT}/${workspaceId}`;
}

export async function assertRecoverable(env: ArchiveBindings, workspaceId: string) {
  const key = sealKey(env, workspaceId);
  if (await readArchive(() => env.FILES.head(key))) throw new Error("Workspace permanent deletion");
}

// Only the independent erasure job can call this, after verifying the permanent decision.
export async function sealWorkspaceFiles(
  env: ArchiveBindings,
  workspaceId: string,
  confirmedPurge: (id: string) => Promise<boolean>,
) {
  const key = sealKey(env, workspaceId);
  if (!(await confirmedPurge(workspaceId))) throw new Error("Missing permanent deletion decision");
  await env.FILES.put(key, "1", { onlyIf: { etagDoesNotMatch: "*" } });
  if (!(await env.FILES.head(key))) throw new Error("Could not verify deletion marker");
}

export async function append(request: Request, env: ArchiveBindings) {
  const key = new URL(request.url).pathname.slice(1);
  const identity = fileIdentity(key);
  const ref = workspaceFileSchema.parse(
    JSON.parse(decodeURIComponent(request.headers.get("x-file") ?? "")),
  );
  const expected = workspaceFileSchema.parse({ ...ref, ...identity, environment: env.ENVIRONMENT });
  const receipt = JSON.stringify(ref);
  if (
    receipt !== JSON.stringify(expected) ||
    Number(request.headers.get("Content-Length")) !== ref.byteLength
  )
    throw new Error("Invalid Workspace file reference");
  await assertRecoverable(env, ref.workspaceId);
  const bytes = await request.arrayBuffer();
  if (bytes.byteLength !== ref.byteLength || (await fileDigest(bytes)) !== ref.digest)
    throw new Error("Invalid source");
  const keys = paths(ref);
  const options = { onlyIf: { etagDoesNotMatch: "*" } };
  await retryArchiveIO(() => env.FILES.put(keys.blob, bytes, options));
  await readBytes(env.FILES, ref);
  await retryArchiveIO(() => env.FILES.put(keys.receipt, receipt, options));
  if ((await readArchive(async () => (await env.FILES.get(keys.receipt))?.text())) !== receipt)
    throw new Error("Conflicting backup");
  await assertRecoverable(env, ref.workspaceId);
  return Response.json(ref);
}

// Operator-only library. The operation owns the fence and supplies a current grant
// and deletion check. This capability is never exposed by the ingestion handler.
export async function repairWorkspaceFile(
  env: ArchiveBindings,
  input: {
    workspaceId: string;
    key: string;
    legacyVersion?: number;
    ref: WorkspaceFile;
    source: R2Bucket;
    authorize: () => Promise<boolean>;
  },
) {
  const { workspaceId, key, source, authorize } = input;
  const ref = workspaceFileSchema.parse(input.ref);
  const expected = workspaceFileSchema.parse({
    ...ref,
    ...fileIdentity(canonicalFileKey(key, input.legacyVersion)),
    environment: env.ENVIRONMENT,
  });
  if (
    ref.workspaceId !== workspaceId ||
    JSON.stringify(expected) !== JSON.stringify(ref) ||
    !(await authorize())
  )
    throw new Error("Workspace file recovery refused");
  await assertRecoverable(env, workspaceId);
  if ((await (await env.FILES.get(paths(ref).receipt))?.text()) !== JSON.stringify(ref))
    throw new Error("Missing Workspace file evidence");
  const bytes = await readBytes(env.FILES, ref);
  if (!(await authorize())) throw new Error("Workspace file recovery revoked");
  await assertRecoverable(env, workspaceId);
  const stored = await source.put(key, bytes, {
    onlyIf: { etagDoesNotMatch: "*" },
    ...(ref.contentType && { httpMetadata: { contentType: ref.contentType } }),
    customMetadata: {
      ...(ref.filename && { filename: ref.filename }),
      ...(ref.uploadedBy && { uploadedBy: ref.uploadedBy }),
    },
  });
  if (!stored) throw new Error("Workspace file already exists");
  const result = await source.get(key);
  if (
    !result ||
    result.version !== stored.version ||
    result.size !== ref.byteLength ||
    (await fileDigest(await result.arrayBuffer())) !== ref.digest ||
    !(await authorize())
  )
    throw new Error("Unverified Workspace file repair");
  await assertRecoverable(env, workspaceId);
  return ref;
}

export async function verifyArchivedFile(env: ArchiveBindings, ref: WorkspaceFile) {
  if (
    ref.environment !== env.ENVIRONMENT ||
    (await readArchive(async () => (await env.FILES.get(paths(ref).receipt))?.text())) !==
      JSON.stringify(ref)
  )
    throw new Error("Unknown archived Workspace file");
  await readBytes(env.FILES, ref);
}

export async function archivedFile(env: ArchiveBindings, key: string) {
  const identity = fileIdentity(key);
  const receipt = workspaceFileSchema
    .pick({ workspaceId: true, kind: true, logicalId: true, version: true, variant: true })
    .parse(identity);
  const path = receiptPath({ ...receipt, environment: env.ENVIRONMENT });
  const raw = await readArchive(async () => (await env.FILES.get(path))?.text());
  if (raw === undefined) return null;
  const ref = workspaceFileSchema.parse(JSON.parse(raw));
  if (paths(ref).receipt !== path) throw new Error("Mismatched archive receipt");
  // The verifier checks the receipt and bytes of every file in the signed manifest.
  return ref;
}
