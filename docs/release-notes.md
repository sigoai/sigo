# Release notes

## Unreleased - Document comments and Workspace sync v5

Select text or a block to start a Document thread. Guests can reply, react and resolve threads without editing the page. Follow a Document to see new comments in Updates alongside Task activity. Editing the page alone sends no update.

### Older clients

Workspace sync moves from v4 to v5. The Service still serves v4, so Desktop 0.1.36 and its `sigo` CLI keep syncing and can discuss Tasks. They do not show Document comments. Release the Service first: a Desktop release waits until production serves v5.

### Workspace migration

The Service rebuilds the Task discussion tables in WorkspaceStore as shared comment tables. Before rollout, rehearse on a representative Workspace copy and record elapsed time. Compare threads, replies, resolutions, reactions, mentions, followers and per-person unread items before and after. Clients reload a fresh snapshot on v5. See [ADR-0123](./adr/0123-comment-subjects-and-document-anchors.md).

### Account Inbox

The account Inbox replaces `mentions` with `waitingMentions` for both Task and Document mentions. Older apps cannot show waiting mentions from other Workspaces until updated. Existing summaries reappear as the Service republishes them.
