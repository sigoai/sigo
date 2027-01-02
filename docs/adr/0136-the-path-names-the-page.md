---
status: accepted
---

# The Path Names the Page

Date: 2027-01-02. The owner approved the direction and delegated the remaining choices, under the brief "best possible user experience, no regard for history, no technical debt, no over-design, large changes are fine, best practice". Sigo has no existing users.

A Task opens at `/?workspaces=01a2ccc6-5d76-7af1-99ca-d48214f7d7a4&task=EDG-1`. This started as a layer over the page of a Computer. Workspaces are now pages of their own, but the query still lets `task`, `project`, `document` and `tab` be set together, every link has to clear a dozen parameters, and nobody can read which Workspace a link belongs to. Desktop has a second grammar (`/?bot=<id>&env=<id>`) for pages that Web already opens by path.

## Decision

### One grammar for Web and Desktop (P2, P3)

**The path says which page it is. The query says how the page is shown, or what lies over it.** The pages that Desktop embeds use the same paths as the browser.

| Page                                    | Path                                                                  |
| --------------------------------------- | --------------------------------------------------------------------- |
| Last place, or first use                | `/`                                                                   |
| Workspace used last, or how to make one | `/workspaces`                                                         |
| Workspace                               | `/<address>`, which leads to `/<address>/tasks`                       |
| Tasks                                   | `/<address>/tasks`, with `?view=`, `?label=`, `?status=` and `?find=` |
| Task                                    | `/<address>/tasks/EDG-1`                                              |
| Projects, Project                       | `/<address>/projects`, `/<address>/projects/<slug>-<shortId>`         |
| Documents, Document                     | `/<address>/documents`, `/<address>/documents/<slug>-<shortId>`       |
| Shared Explainers, one of them          | `/<address>/explainers`, `/<address>/explainers/<id>`                 |
| A person's own Explainers, one of them  | `/explainers`, `/explainers/<id>`                                     |
| Computer                                | `/computers/<id>`                                                     |
| Space                                   | `/computers/<id>/spaces/<coreId>/<spaceId>`, with `?tab=`             |
| Terminal                                | `/computers/<id>/terminals/<coreId>/<terminalId>`                     |
| Bot, New Bot                            | `/computers/<id>/bots/<botId>`, `/computers/<id>/bots/new`            |
| Local Task of a Bot                     | `/computers/<id>/bots/<botId>/tasks/<taskId>`                         |
| Connector to sign in to again or review | `/computers/<id>/connectors/<connectionId>`                           |

- **A comment is a place on a page**: `?comment=<id>` on a Task or a Document.
- **The page of a Bot says what it opens**: `?conversation=<id>` a conversation other than the Main one, `?outside=<id>` one outside Sigo, `?decision=<id>` the question to answer, `?task=<id>` a Task in Bot home, `?message=<seq>` a message in the conversation and `?connectors=show|add` its Connectors.
- **A dialog over a page takes no path.** Settings stay `?settings=<section>` and Workspace settings stay `?workspaceSettings=<page>`, so closing them returns to the Task below. Desktop may show a page such as New Bot in a window of its own; it still has a path, because nothing lies below it.
- **A Task link holds the Task and nothing else.** The View or filter it was opened from stays in the history entry, not in the link.
- **A Task without a number yet** opens by its id, and the address bar changes to the number once the Service assigns it.
- **`?service=` appears only for a Service other than the one of the site.**
- **Every old spelling ends at one.** A former Workspace address, a former Task number, another case, or an old slug opens the page and replaces the URL with the current one.
- **A query that is not ours changes nothing.** Chat and mail programs add `utm_source` and the like to a link, and the page still opens. Home is the exception, so that a former address stays unknown.
- **The tab title names the page**: `EDG-1 Fix the login - edgeX`.
- `sigo://` links to places carry the same paths.
- **Desktop opens New Bot, a Local Task and a Connector in windows of its own.** Their paths are in the grammar and the browser has no route for them yet, so nothing makes a Web link to one.
- **Mobile opens an Explainer and a terminal from a link that it receives.** The phone itself gives `https://` Explainer links to the browser. The app associates only the decisions of a Bot.
- **One builder and one parser** in TypeScript, and one of each in Rust, held together by shared golden vectors. Nothing else writes or reads a path. The Bots context adds and reads the place on the page of a Bot (`?conversation=`, `?decision=`, `?task=`, `?message=`), and leaves out what it cannot read, so that a link in an old message still opens the Bot.

### Every Workspace has an address (P1, P2)

- **The Workspace address is the first part of the path.** It stays unique on the Service, and a former address keeps leading to its Workspace and is never given to another ([ADR-0128](./0128-lark-verification-guards-a-workspace.md)). It is required from creation and no longer belongs to Lark. APIs, sync and stored references keep the Workspace id.
- **The UI calls it `Workspace URL`.** The Owner changes it in the General page of Workspace settings.
- **New Workspace fills it in.** It comes from the name, or from the Workspace key in lower case when the name has letters outside the Latin alphabet. When it is taken, a number is added: `edgex-2`. The field shows the whole URL, can be edited, and is checked while typing. The Service decides.
- **A client that sends no address still makes a Workspace.** Desktop 0.1.43 is one. The Service takes the first free address for the name, or for the key.
- An address has 2 to 63 characters instead of 3 to 63, so that a short key fits.
- **The first part of every route and public page is reserved,** and a test compares the routes with the list. Names that a site of ours is likely to need, such as `pricing`, `docs` and `blog`, are reserved too.
- **Lark sign-in asks for the Workspace URL, not the name.** With `edgex` and `edgex-2`, a name no longer leads to one Workspace. Connecting Lark uses the address that exists and makes none.

### A wrong link says that it is wrong (P1)

- **An address that no Workspace has shows `This Workspace does not exist`**, with a way to the person's own Workspaces. An address of a Workspace the person is not in offers `Request access`.
- This tells a signed-in person that an address is taken. Choosing an address in New Workspace tells them the same, so hiding it here would protect nothing and would let someone with a mistyped link wait for an approval that nobody can give.
- **Nothing else is told**: not the name, the Owner or the Members, nor whether a Task, Project or Document in the link exists. A deleted Workspace looks like one that does not exist, except to people who can restore it.
- A device resolves addresses from the Workspaces it holds, so known links open offline. An unknown address offline says that it needs a connection.

### Old URLs stop working (exception to P4)

The query forms are removed with no redirect, in Web, Desktop, the CLI, Mobile and the Service together. An old URL opens the home page, and `tooling/page-address-rule.mjs` keeps the forms out of code and tests. URLs are a contract, and P4 would ask for a redirect; with no users there is nobody to keep the promise to. Data is not part of the exception: a migration gives every existing Workspace an address from its key, with a number when it is taken, before the column becomes required.

## Considered options

- **The Workspace key as the first part.** Rejected: it is unique only among the Workspaces of one Owner.
- **A prefix, as in `/w/edgex/tasks`.** It needs no reserved words, but every link carries it forever. Linear and Multica both put the Workspace first.
- **The title in a Task link, as in Linear.** Rejected: the number is enough, and the link would change with the title.
- **Full ids for Projects, as in Multica.** Rejected: `<slug>-<shortId>` is shorter and readable.
- **Workspace settings as pages with a path.** Rejected: it loses the page below, or needs a new design that no one asked for.
- **Only Workspace pages.** Rejected: it leaves two grammars, and Desktop would keep parsing both.
- **The same answer for an unknown address and for no access.** Rejected, as above.

## Consequences

- Ordinary Workspaces take addresses too, so a company may find its name taken and get another. It is first come, first served.
- A top-level route added later can meet an address that is in use. Prefer a new page under an existing first part.
- The path holds no Computer while a Workspace is open. Returning goes through history or the last place. No terminal is lost by this: the Workspaces view already replaces the page of the Computer.
- This revises the link formats in [ADR-0064](./0064-project-lifecycle-and-workspace-content-naming.md) and [ADR-0069](./0069-documents-architecture.md), and how ADR-0128 names and asks for an address.

## Order of work

1. The address: required, filled in at creation, editable in General, reserved words, and the migration.
2. The grammar in TypeScript and Rust with golden vectors.
3. Web, Desktop, the CLI, Mobile and the Service move to it in one release, and the query forms go.
4. Tab titles, the page for an unknown address, and Lark sign-in by Workspace URL, from boards drawn first.
