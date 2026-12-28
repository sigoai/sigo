// @generated from contexts/connectors/catalog.json by tooling/check/connector-catalog.mjs.
// Do not edit by hand; run `pnpm connectors:generate`.
import type { ConnectorCatalogEntry } from "./types.ts";

/** Every connector that ships with this release (ADR-0110). */
export const CONNECTOR_CATALOG: readonly ConnectorCatalogEntry[] = [
  {
    "id": "github",
    "name": "GitHub",
    "description": "Read code and issues, open pull requests",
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
    "description": "Find, write and update issues",
    "category": "planning",
    "mark": "linear",
    "serverUrl": "https://mcp.linear.app/mcp",
    "signIn": [
      "oauth",
      "token"
    ],
    "ownWriteTools": [
      "CreateDocument",
      "CreateIssue",
      "CreateProject",
      "CreateProjectMilestone",
      "EditComment",
      "PostComment",
      "UpdateDocument",
      "UpdateIssue",
      "UpdateProject",
      "UpdateProjectMilestone"
    ]
  },
  {
    "id": "sentry",
    "name": "Sentry",
    "description": "Look into errors and settle them",
    "category": "monitoring",
    "mark": "sentry",
    "serverUrl": "https://mcp.sentry.dev/mcp",
    "signIn": [
      "oauth"
    ],
    "ownWriteTools": [
      "add_issue_note",
      "update_issue"
    ]
  },
  {
    "id": "notion",
    "name": "Notion",
    "description": "Read and write pages and databases",
    "category": "knowledge",
    "mark": "notion",
    "serverUrl": "https://mcp.notion.com/mcp",
    "signIn": [
      "oauth"
    ],
    "ownWriteTools": [
      "notion-create-pages",
      "notion-update-page",
      "notion-create-comment",
      "notion-update-comment",
      "notion-create-database",
      "notion-create-view",
      "notion-update-view"
    ]
  },
  {
    "id": "vercel",
    "name": "Vercel",
    "description": "Follow deployments and read their logs",
    "category": "infrastructure",
    "mark": "vercel",
    "serverUrl": "https://mcp.vercel.com",
    "signIn": [
      "oauth"
    ],
    "ownWriteTools": []
  },
  {
    "id": "cloudflare",
    "name": "Cloudflare",
    "description": "Look after Workers, domains and storage",
    "category": "infrastructure",
    "mark": "plug",
    "serverUrl": "https://mcp.cloudflare.com/mcp",
    "signIn": [
      "oauth"
    ],
    "ownWriteTools": [
      "docs",
      "search"
    ]
  }
];
