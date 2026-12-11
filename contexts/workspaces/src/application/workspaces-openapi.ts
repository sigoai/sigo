import { OpenAPIGenerator, type OpenAPI } from "@orpc/openapi";
import { ZodToJsonSchemaConverter } from "@orpc/zod/zod4";

import { WORKSPACES_API_BASE_PATH, workspacesContract } from "../contract.ts";

// OpenAPI description of the Workspace API (ADR-0044 user story 33), generated from the same oRPC contract the server
// implements and the clients call, so it cannot drift from the routes. Served as `GET /v1/workspaces/openapi.json`.

/** Path of the OpenAPI document relative to the API base path, like the contract routes. */
export const WORKSPACES_OPENAPI_PATH = "/workspaces/openapi.json";

const generator = new OpenAPIGenerator({ schemaConverters: [new ZodToJsonSchemaConverter()] });

let document: Promise<OpenAPI.Document> | undefined;

/** The OpenAPI 3.1 document for every Workspace route; generated once per isolate. */
export function workspacesOpenAPIDocument(): Promise<OpenAPI.Document> {
  document ??= generator.generate(workspacesContract, {
    info: { title: "Sigo Workspace API", version: "1" },
    servers: [{ url: WORKSPACES_API_BASE_PATH }],
  });
  return document;
}
