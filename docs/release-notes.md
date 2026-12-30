# Release notes

## Unreleased - Side conversations of a Bot

Start a conversation with a Bot for one topic with `New conversation`, or with a topic in the direct chat on Lark or Telegram. Each one keeps its own context and is answered while another one works. `Conversations` in Bot home lists them. Rename, archive or delete one from its row or its name.

### Release Desktop, Web and Mobile together

The Bot conversation protocol changes with a version, and a computer refuses a client of another version. Release Desktop, Web and Mobile at the same time. Until both sides are updated, Bots do not open and the client asks for the update.

### Bots migration

The first start migrates `bots.sqlite` on each computer once. The migration rebuilds the table of conversations and keeps every Main, Routine and Outside conversation with its messages, cards and read position. The chat apps have one migration of their own in the same file.

The encrypted read snapshot and the package that moves a Bot to another computer change with it. The computer publishes its snapshots again after the update. A new Sigo reads the packages of older versions, but an older Sigo refuses a new package and asks for an update, so update both computers before you move a Bot. See [ADR-0116](./adr/0116-work-on-a-task-is-answered-on-the-task.md).

## Unreleased - Document comments and Workspace sync v5

Select text or a block to start a Document thread. Guests can reply, react and resolve threads without editing the page. Follow a Document to see new comments in Updates alongside Task activity. Editing the page alone sends no update.

### Older clients

Workspace sync moves from v4 to v5. The Service still serves v4, so Desktop 0.1.36 and its `sigo` CLI keep syncing and can discuss Tasks. They do not show Document comments. Release the Service first: a Desktop release waits until production serves v5.

### Workspace migration

The Service rebuilds the Task discussion tables in WorkspaceStore as shared comment tables. Before rollout, rehearse on a representative Workspace copy and record elapsed time. Compare threads, replies, resolutions, reactions, mentions, followers and per-person unread items before and after. Clients reload a fresh snapshot on v5. See [ADR-0123](./adr/0123-comment-subjects-and-document-anchors.md).

### Account Inbox

The account Inbox replaces `mentions` with `waitingMentions` for both Task and Document mentions. Older apps cannot show waiting mentions from other Workspaces until updated. Existing summaries reappear as the Service republishes them.
