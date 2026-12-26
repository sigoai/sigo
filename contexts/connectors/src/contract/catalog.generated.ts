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
    "accessUrl": "https://github.com/apps/sigoai/installations/new",
    "ownWriteTools": [
      "add_comment_to_pending_review",
      "add_issue_comment",
      "add_reply_to_pull_request_comment",
      "create_branch",
      "issue_write",
      "sub_issue_write",
      "update_issue_comment"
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
