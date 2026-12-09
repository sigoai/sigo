import { OpenAPIGenerator, type OpenAPI } from "@orpc/openapi";
import { ZodToJsonSchemaConverter } from "@orpc/zod/zod4";

import { SPACES_API_BASE_PATH, spacesContract } from "../contract.ts";

// OpenAPI description of the Space API (ADR-0044 user story 33), generated from the same oRPC contract the server
// implements and the clients call, so it cannot drift from the routes. Served as `GET /v1/spaces/openapi.json`.

/** Path of the OpenAPI document relative to the API base path, like the contract routes. */
export const SPACES_OPENAPI_PATH = "/spaces/openapi.json";

const generator = new OpenAPIGenerator({ schemaConverters: [new ZodToJsonSchemaConverter()] });

let document: Promise<OpenAPI.Document> | undefined;

/** The OpenAPI 3.1 document for every Space route; generated once per isolate. */
export function spacesOpenAPIDocument(): Promise<OpenAPI.Document> {
  document ??= generator.generate(spacesContract, {
    info: { title: "Sigo Space API", version: "1" },
    servers: [{ url: SPACES_API_BASE_PATH }],
  });
  return document;
}
