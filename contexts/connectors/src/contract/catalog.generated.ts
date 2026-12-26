// @generated from contexts/connectors/catalog.json by tooling/check/connector-catalog.mjs.
// Do not edit by hand; run `pnpm connectors:generate`.
import type { ConnectorCatalogEntry } from "./types.ts";

/** Every connector that ships with this release (ADR-0107). */
export const CONNECTOR_CATALOG: readonly ConnectorCatalogEntry[] = [
  {
    "id": "github",
    "name": "GitHub",
    "description": "Read code and issues, open pull requests",
    "category": "development",
    "mark": "github",
    "serverUrl": "https://api.githubcopilot.com/mcp/",
    "signIn": [
      "token"
    ],
    "ownWriteTools": []
  },
  {
    "id": "linear",
    "name": "Linear",
    "description": "Find, write and update issues",
    "category": "planning",
    "mark": "linear",
    "serverUrl": "https://mcp.linear.app/mcp",
    "signIn": [
      "oauth",
      "token"
    ],
    "ownWriteTools": [
      "save_comment",
      "save_document",
      "save_issue",
      "save_milestone",
      "save_project"
    ]
  }
];
