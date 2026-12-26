// @generated from contexts/connectors/catalog.json by tooling/check/connector-catalog.mjs.
// Do not edit by hand; run `pnpm connectors:generate`.
import type { ConnectorCatalogEntry } from "./types.ts";

/** Every connector that ships with this release (ADR-0107). */
export const CONNECTOR_CATALOG: readonly ConnectorCatalogEntry[] = [
  {
    "id": "github",
    "name": "GitHub",
    "description": "Repositories, issues, pull requests and CI",
    "category": "development",
    "mark": "github",
    "serverUrl": "https://api.githubcopilot.com/mcp/",
    "signIn": [
      "device_code",
      "token"
    ],
    "ownWriteTools": [
      "add_comment_to_pending_review",
      "create_branch",
      "sub_issue_write"
    ]
  },
  {
    "id": "linear",
    "name": "Linear",
    "description": "Issues, projects and team updates",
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
