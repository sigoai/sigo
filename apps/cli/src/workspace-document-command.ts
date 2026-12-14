import { spawn } from "node:child_process";
import { once } from "node:events";
import { constants } from "node:fs";
import { mkdtemp, open, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { isCancel, select } from "@clack/prompts";
import {
  documentEditPath,
  documentEditSnapshotSchema,
  saveDocumentEditResultSchema,
  type SaveDocumentEditInput,
} from "@sigo/collab/schema";
import {
  CREATE_DOCUMENT_MUTATION,
  createDocumentId,
  createDocumentInputSchema,
  createDocumentResultSchema,
  documentLinkReference,
  findLinkedDocument,
  generateTrailingSortKey,
  type WorkspaceDocumentListItem,
} from "@sigo/documents/contract";

import { resolveAccount } from "./account-session.ts";
import type { CliContext } from "./context.ts";
import { CliFailure } from "./output.ts";
import { canChooseReference, chooseReference } from "./reference-command.ts";
import { referenceControlCharacters } from "./reference-grammar.ts";
import { openWorkspaceWeb, type WebFlags } from "./resource-web.ts";
import {
  cacheText,
  readCatalog,
  selectWorkspace,
  submitWorkspaceMutation,
  workspaceRequest,
  workspaceRoleText,
  workspaceSelector,
  type WorkspaceFlags,
} from "./workspace-command.ts";

export type DocumentCreateFlags = WorkspaceFlags & { parent: string | undefined; noWait: boolean };
export type DocumentEditFlags = WorkspaceFlags & { stdin: boolean };
const maxMarkdownBytes = 512 * 1024;

async function selectedWorkspace(context: CliContext, flags: WorkspaceFlags) {
  const catalog = await readCatalog(context);
  return selectWorkspace(context, catalog, workspaceSelector(catalog, flags));
}

async function listDocuments(context: CliContext, workspaceId: string) {
  const result = await workspaceRequest(context, { action: "document_list", id: workspaceId });
  if (result.type !== "document_list")
    throw new CliFailure("failed", "Could not list Documents.", "sigo workspace list");
  return result;
}

function chooseDocument(documents: readonly WorkspaceDocumentListItem[], selector: string) {
  const exact =
    documents.find((entry) => entry.id === selector) ?? findLinkedDocument(documents, selector);
  if (exact) return exact;
  const title = selector.trim().toLowerCase();
  const matches = documents.filter((entry) => entry.title.toLowerCase() === title);
  if (matches.length === 1 && matches[0]) return matches[0];
  if (matches.length > 1)
    throw new CliFailure(
      "usage",
      "More than one Document has that title. Use its ID.",
      "sigo document list",
    );
  throw new CliFailure("usage", "No Document matches that reference.", "sigo document list");
}

function display(value: string) {
  return value.replaceAll(referenceControlCharacters, " ");
}

export async function documentList(context: CliContext, flags: WorkspaceFlags) {
  const workspace = await selectedWorkspace(context, flags);
  const reply = await listDocuments(context, workspace.id);
  const documents = reply.documents.sort(
    (a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id),
  );
  const rows = documents.map((entry) => `${entry.id}  ${display(entry.title)}`);
  await context.output.result(
    { ...reply, documents },
    [
      `${workspace.key}  ${workspaceRoleText(workspace)}`,
      ...(rows.length ? rows : ["No Documents."]),
      "",
      cacheText(reply.cache),
    ].join("\n"),
    true,
  );
}

export async function documentView(
  context: CliContext,
  flags: WorkspaceFlags & WebFlags,
  selector?: string,
) {
  const next = "sigo document list";
  if (selector === undefined && !canChooseReference(context.output.json))
    throw new CliFailure("usage", "Enter a Document ID or unique title.", next);
  const workspace = await selectedWorkspace(context, flags);
  const list = await listDocuments(context, workspace.id);
  const chosen =
    selector === undefined
      ? chooseDocument(
          list.documents,
          await chooseReference(
            "Document",
            list.documents.map(({ id, title }) => ({ value: id, label: display(title), hint: id })),
            next,
          ),
        )
      : chooseDocument(list.documents, selector);
  if (flags.web) {
    return openWorkspaceWeb(context, workspace.id, {
      kind: "document",
      id: documentLinkReference(chosen),
    });
  }
  const result = await workspaceRequest(context, {
    action: "document_view",
    id: workspace.id,
    documentId: chosen.id,
  });
  if (result.type !== "document_view")
    throw new CliFailure("failed", "Could not read the Document.", "sigo document list");
  const markdown = process.stdout.isTTY
    ? result.document.markdown
        .split("\n")
        .map((line) => line.split("\t").map(display).join("\t"))
        .join("\n")
    : result.document.markdown;
  await context.output.result(result, markdown, true);
}

export async function documentCreate(
  context: CliContext,
  flags: DocumentCreateFlags,
  title: string,
) {
  const workspace = await selectedWorkspace(context, flags);
  if (workspace.role === "guest")
    throw new CliFailure("usage", "Guests can only view this Workspace.", "sigo document list");
  const existing = await listDocuments(context, workspace.id).catch(() => null);
  const parentId =
    flags.parent === undefined
      ? undefined
      : chooseDocument(
          (existing ?? (await listDocuments(context, workspace.id))).documents,
          flags.parent,
        ).id;
  const siblings = (existing?.documents ?? []).filter(
    (entry) => entry.deletedAt === null && entry.parentId === (parentId ?? null),
  );
  let maxSortKey: string | null = null;
  for (const sibling of siblings) {
    if (maxSortKey === null || sibling.sortKey > maxSortKey) {
      maxSortKey = sibling.sortKey;
    }
  }
  const id = createDocumentId();
  const sortKey = generateTrailingSortKey(maxSortKey);
  const trimmedTitle = title.trim();
  const parsed = createDocumentInputSchema.safeParse({
    id,
    title: trimmedTitle,
    sortKey,
    ...(parentId && { parentId }),
  });
  if (!parsed.success || trimmedTitle.length === 0)
    throw new CliFailure(
      "usage",
      "A Document title must contain 1 to 256 characters.",
      "sigo document create --help",
    );

  const reply = await submitWorkspaceMutation(
    context,
    workspace.id,
    {
      mutationId: crypto.randomUUID(),
      type: CREATE_DOCUMENT_MUTATION,
      payload: parsed.data,
    },
    { wait: !flags.noWait },
  );
  const document = reply.queued
    ? undefined
    : createDocumentResultSchema.parse(reply.result).document;
  await context.output.result(
    {
      type: "document_create",
      id,
      mutationId: reply.mutationId,
      queued: reply.queued,
      ...(document && { document }),
    },
    reply.queued ? `Document creation queued: ${id}` : `Document created: ${id}`,
  );
}

function tooMuchMarkdown() {
  return new CliFailure("usage", "Document Markdown exceeds 512 KB.", "sigo document edit --help");
}

async function readStdin() {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const raw of process.stdin) {
    const chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(String(raw));
    length += chunk.byteLength;
    if (length > maxMarkdownBytes) throw tooMuchMarkdown();
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function openEditor(markdown: string) {
  const directory = await mkdtemp(join(tmpdir(), "sigo-document-"));
  const path = join(directory, "document.md");
  try {
    await writeFile(path, markdown, { mode: 0o600 });
    const editor = process.env.EDITOR?.trim() || "vi";
    const env = { ...process.env };
    delete env.SIGO_TOKEN;
    const processEditor = spawn("/bin/sh", ["-c", `${editor} "$1"`, "sigo-document-editor", path], {
      env,
      stdio: "inherit",
    });
    const [code] = await once(processEditor, "exit");
    if (code !== 0)
      throw new CliFailure(
        "failed",
        "The editor did not finish successfully.",
        "Check $EDITOR and retry.",
      );
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const fileInfo = await file.stat();
      if (!fileInfo.isFile() || fileInfo.size > maxMarkdownBytes) throw tooMuchMarkdown();
      const contents = await file.readFile();
      if (contents.byteLength > maxMarkdownBytes) throw tooMuchMarkdown();
      return contents.toString("utf8");
    } finally {
      await file.close();
    }
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
}

function documentConflict() {
  return new CliFailure(
    "document_conflict",
    "The same Document block changed while you were editing.",
    "Open the Document in a terminal to choose Keep mine or Keep theirs.",
  );
}

export async function documentEdit(
  context: CliContext,
  flags: DocumentEditFlags,
  selector: string,
) {
  const workspace = await selectedWorkspace(context, flags);
  if (workspace.role === "guest")
    throw new CliFailure("usage", "Guests can only view this Workspace.", "sigo document list");
  const list = await listDocuments(context, workspace.id);
  const { id } = chooseDocument(list.documents, selector);
  const { service, credential } = await resolveAccount(context);
  const url = new URL(documentEditPath(workspace.id, id), service);
  const headers = {
    Authorization: `Bearer ${credential.bearer}`,
    "Content-Type": "application/json",
  };

  async function request(body?: SaveDocumentEditInput) {
    const response = await fetch(url, {
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
      ...(body && { method: "POST", body: JSON.stringify(body) }),
    }).catch(() => {
      throw new CliFailure(
        "failed",
        body ? "Could not confirm the Document save." : "Could not open the Document editor.",
        "sigo document view " + id,
      );
    });
    if (response.status === 401)
      throw new CliFailure("sign_in_required", "Sign in to your Sigo account.", "sigo login");
    if (response.status === 403)
      throw new CliFailure(
        "usage",
        "You do not have permission to edit this Document.",
        "sigo document view " + id,
      );
    if (response.status === 404)
      throw new CliFailure("usage", "The Document is no longer available.", "sigo document list");
    return response.json().catch(() => null);
  }

  const base = documentEditSnapshotSchema.safeParse(await request());
  if (!base.success)
    throw new CliFailure(
      "failed",
      "The Service did not return a Document editor base.",
      "sigo document view " + id,
    );
  const markdown =
    flags.stdin || !process.stdin.isTTY ? await readStdin() : await openEditor(base.data.markdown);
  const decisions = new Map<number, SaveDocumentEditInput["decisions"][number]>();
  for (;;) {
    const result = saveDocumentEditResultSchema.safeParse(
      await request({
        base: base.data.base,
        markdown,
        decisions: [...decisions.values()],
      }),
    );
    if (!result.success)
      throw new CliFailure(
        "failed",
        "The Service could not save the Document.",
        "sigo document view " + id,
      );
    if (result.data.kind === "saved") {
      await context.output.result(
        { type: "document_edit", id, markdown: result.data.markdown },
        `Document saved: ${id}`,
      );
      return;
    }
    if (result.data.kind === "error")
      throw new CliFailure("usage", result.data.message, "sigo document view " + id);
    if (!process.stdin.isTTY || !process.stderr.isTTY || context.output.json)
      throw documentConflict();
    for (const conflict of result.data.conflicts) {
      const choice = await select({
        message: "This Document block changed while you were editing.",
        output: process.stderr,
        options: [
          { value: "mine", label: "Keep mine", hint: display(conflict.mine).slice(0, 120) },
          { value: "theirs", label: "Keep theirs", hint: display(conflict.theirs).slice(0, 120) },
        ],
      });
      if (isCancel(choice)) throw documentConflict();
      decisions.set(conflict.id, { id: conflict.id, fingerprint: conflict.fingerprint, choice });
    }
  }
}
