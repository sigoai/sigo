import { z } from "zod";

const segment = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
export const workspaceFileSchema = z.strictObject({
  environment: segment,
  workspaceId: segment,
  kind: z.enum(["attachment", "revision", "explainer"]),
  logicalId: segment,
  version: z.int().positive(),
  variant: z.enum(["file", "json", "body.html", "desktop.png", "phone.png"]),
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  byteLength: z
    .int()
    .positive()
    .max(25 * 1024 * 1024),
  contentType: z.string().max(128).optional(),
  filename: z.string().max(128).optional(),
  uploadedBy: segment.optional(),
});
export type WorkspaceFile = z.infer<typeof workspaceFileSchema>;
export interface FileArchive {
  environment: string;
  fetch(request: Request): Promise<Response>;
}

export function fileIdentity(key: string) {
  const copy =
    /^workspace-copies\/([\w-]+)\/([\w-]+)\/v([1-9]\d*)\/(body\.html|desktop\.png|phone\.png)$/.exec(
      key,
    );
  if (copy)
    return {
      workspaceId: copy[1],
      kind: "explainer",
      logicalId: copy[2],
      version: Number(copy[3]),
      variant: copy[4],
    };
  const match = /^workspaces\/([\w-]+)\/(attachments\/([\w-]+)|revisions\/([\w-]+)\.json)$/.exec(
    key,
  );
  if (!match) throw new Error("Unknown Workspace file");
  return {
    workspaceId: match[1],
    kind: match[3] ? "attachment" : "revision",
    logicalId: match[3] ?? match[4],
    version: 1,
    variant: match[3] ? "file" : "json",
  };
}

export async function fileDigest(bytes: ArrayBuffer) {
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, "0")).join("");
}

export function canonicalFileKey(key: string, legacyVersion?: number) {
  if (legacyVersion === undefined) return key;
  const [prefix, workspaceId, entryId, variant, ...extra] = key.split("/");
  if (prefix !== "workspace-copies" || extra.length) throw new Error("Invalid Workspace copy key");
  return `${prefix}/${workspaceId}/${entryId}/v${legacyVersion}/${variant}`;
}

export async function protectWorkspaceFile(
  source: R2Bucket,
  key: string,
  archive: FileArchive,
  legacyVersion?: number,
) {
  const archiveKey = canonicalFileKey(key, legacyVersion);
  const identity = fileIdentity(archiveKey);
  const object = await source.get(key);
  if (!object) throw new Error("Missing Workspace file");
  const bytes = await object.arrayBuffer();
  const ref = workspaceFileSchema.parse({
    environment: archive.environment,
    ...identity,
    digest: await fileDigest(bytes),
    byteLength: object.size,
    ...(object.httpMetadata?.contentType && { contentType: object.httpMetadata.contentType }),
    ...(object.customMetadata?.filename && { filename: object.customMetadata.filename }),
    ...(object.customMetadata?.uploadedBy && { uploadedBy: object.customMetadata.uploadedBy }),
  });
  const response = await archive.fetch(
    new Request("https://archive.internal/" + archiveKey, {
      method: "PUT",
      body: bytes,
      headers: {
        "Content-Length": String(bytes.byteLength),
        "x-file": encodeURIComponent(JSON.stringify(ref)),
      },
    }),
  );
  if (
    !response.ok ||
    JSON.stringify(workspaceFileSchema.parse(await response.json())) !== JSON.stringify(ref) ||
    (await source.head(key))?.version !== object.version
  )
    throw new Error("Workspace backup verification failed");
  return ref;
}

export interface WorkspaceFileBindings {
  WORKSPACE_FILE_ARCHIVE?: Fetcher;
  WORKSPACE_FILE_ENVIRONMENT?: string;
}

export function workspaceFileArchive(env: WorkspaceFileBindings): FileArchive | undefined {
  const service = env.WORKSPACE_FILE_ARCHIVE;
  const environment = env.WORKSPACE_FILE_ENVIRONMENT;
  if (!service && !environment) return undefined;
  return {
    environment: segment.parse(environment),
    fetch(request) {
      if (!service) throw new Error("Workspace file archive unavailable");
      return service.fetch(request);
    },
  };
}

export async function collectWorkspaceFile(
  bucket: R2Bucket,
  key: string,
  archive: FileArchive | undefined,
  eligible: () => boolean = () => true,
) {
  if (!archive) throw new Error("Workspace file protection unverified");
  if (!(await bucket.head(key))) return;
  await protectWorkspaceFile(bucket, key, archive);
  if (eligible()) await bucket.delete(key);
}

export async function putImmutableFile(
  bucket: R2Bucket,
  key: string,
  bytes: ArrayBuffer,
  archive: FileArchive | undefined,
  contentType?: string,
) {
  const stored = await bucket.put(key, bytes, {
    onlyIf: { etagDoesNotMatch: "*" },
    ...(contentType && { httpMetadata: { contentType } }),
  });
  if (!stored) {
    const existing = await bucket.get(key);
    if (!existing || (await fileDigest(await existing.arrayBuffer())) !== (await fileDigest(bytes)))
      throw new Error("Workspace file changed");
  }
  if (archive) await protectWorkspaceFile(bucket, key, archive);
  return bytes.byteLength;
}
