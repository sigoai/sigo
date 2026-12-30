---
status: accepted
---

# Connectors: Shared Sign-ins, a Catalog of Remote MCP Servers, and Tools Found on Demand

Date: 2026-12-26. Accepted by the owner on 2026-12-26, under the brief "best possible user experience, no legacy burden, no technical debt, large changes are fine, sound architecture, no over-design, best practice". Built by SIGO-1351. SIGO-1463 added notifications for a broken connection during a Routine turn. Amends [ADR-0031](./0031-bot-agent-layering-capability-contexts-and-pi-engine-quarantine.md) (what the `connectors` context holds) and [ADR-0046](./0046-feature-plans-own-models-and-one-billing-channel.md) (what the MCP server limit counts). Keeps [ADR-0030](./0030-container-unified-bot-runtime-and-zero-knowledge-cloud-environments.md): tokens live only on the computer.

> Amended by [Design Decision 0241](../design/decisions/0241-a-bot-proposes-a-bot.md) (2026-12-30, not implemented yet): a Bot created from the card of another Bot starts with the grants that the card showed. The owner's `Create` is the press that gives them. A Bot made in New Bot still has none.

A Bot can use GitHub, Linear, Sentry and Slack through tools written by hand in `sigo-connectors`, and remote MCP servers the owner adds by address. Read on 2026-12-26, the code has three faults:

- **Signing in with OAuth cannot work.** The client id defaults to a made-up value (`sigo-linear`), the web client never sends a real one, and the token request carries no client secret. Only a pasted token connects.
- **A token is never refreshed.** The refresh token and the expiry are saved and never used, so a connection ends in `reauth_required` when its token expires.
- **A service is a release.** The catalog is code, written once in Rust and once in TypeScript: four services, eighteen tools.

Two products were read for this, not tested: another agent tool (most sign-ins belong to one bot; no difference between reading and writing) and berth (one sign-in shared by a user's bots through grants; its own OAuth apps, with their secrets on its servers).

## Words

The words of the glossary stay. What changes is marked.

| Term                 | Meaning                                                                                                                          |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| **Connector**        | The definition of an external service a Bot can use. From the catalog, or a remote MCP server the owner adds by address          |
| **Connection**       | One sign-in to a connector, saved on an Environment and shared by its Bots. **New:** one account may have several                |
| **Connection grant** | What one Bot may do with one connection: `off`, `read` or `write`. **New:** the separate switch for automatic own writes is gone |

- **UI:** the list in Bot settings is `Connectors`, no longer `Connected services` ([Design Decision 0051](../design/decisions/0051-bot-home-and-sidebar.md)). A row names the connection: the service and the account.
- **Not `app`.** The glossary avoids it for connectors, and a **Chat app** is something else: where a Bot is reached, not what it uses ([ADR-0109](./0109-chat-apps.md)).

## Decision

### One sign-in for the computer, one switch for each Bot (P1, P2)

- **A connection belongs to the Environment.** The owner signs in once. Its token is refreshed in one place and repaired in one place.
- **A Bot uses a connection only through its own grant.** A new Bot has none. The Bot the owner connected from gets `write`; every other Bot has `off` until the owner turns it on there, with one press and no sign-in.
- **One account may have several connections.** Many services let the owner choose at sign-in what is shared: repositories, a workspace, pages, a project. A second sign-in with another choice is a second connection, and a Bot that should see less gets that one. This is what a sign-in owned by each Bot would give, without making every Bot sign in.
- **A Bot uses at most one connection of a connector at a time.** Choosing another one replaces it, so the model never sees the same tool twice.
- **The owner acts from the Bot.** `Add` in a Bot's `Connectors` offers a connection that already exists first, and `Connect another account` beside it. Computer settings list every connection with the Bots that use it.

### The catalog is data, and most of it is remote MCP servers (P3)

- **One file in the repository** holds the catalog. The Rust and TypeScript copies are generated from it and ship with a release. An entry has an id, a name, one line of description, a category, a mark, the address of the service's remote MCP server, how to sign in, the few tools marked `own write`, and the few reads that may show a secret.
- **Sigo's servers never send the catalog.** A catalog they could change would let them point a Bot at a server of their choosing.
- **The tools written by hand are deleted,** with the manifests of both languages. A service's own MCP server lists its tools.
- **Only what was tried is listed.** An entry ships after someone signed in with a real account, saw the token refreshed, and called a tool. A weekly job in CI reads every entry's OAuth metadata and fails when a service changes it.
- **Owner-added servers stay,** under `Add by URL`. Each is a connector of its own.

### Signing in needs no secret held by Sigo (P4)

The owner's computer is the OAuth client. Sigo's servers hold no client secret and never see a token.

1. The Host daemon reads the server's protected resource metadata and its authorization server's metadata (RFC 9728, RFC 8414).
2. It names itself with a client ID metadata document published by the account service, or registers itself where the server offers only dynamic client registration. A self-hosted service always registers. What a registration returns, a client secret included, is saved on the computer for that authorization server.
3. It starts the authorization code flow with PKCE (S256) and the server's address as the `resource`.
4. The browser returns to the account service's `/oauth/callback`, which keeps nothing and passes the code on to the app that started the sign-in. That app hands it to the computer over its Secure channel.
5. The Host daemon exchanges the code and saves the tokens encrypted, as it does today.

- **The redirect goes through the account service and not to a port on the computer,** because the app the owner holds may be a phone or a browser on another machine.
- **The callback address is the same for every app,** as a registration and the metadata document fix it, so the `state` says which app to go back to. The account service reads it there and accepts only Sigo's own addresses.
- **Desktop opens the system browser,** never a web view of its own, and comes back to the front when the sign-in ends.
- **Read on 2026-12-26, not signed in to:** of fourteen servers, twelve allow this without an agreement with the vendor: Linear, Sentry, Notion, Atlassian, Vercel, Cloudflare, PostHog, Neon and Context7 by metadata document or registration, and Supabase, Netlify and Stripe by registration only. All fourteen offer PKCE with S256 and refresh tokens. GitHub and Slack accept only clients registered with them beforehand.
- **Tried once, on 2026-12-26, with Linear,** by a throwaway script that registered itself and redirected to a port on the computer: no client secret was issued, the access token lasts a day, a refresh returns a new refresh token, the access token from before the refresh still worked, and revoking ended it. The redirect through the account service and the metadata document were not part of it.
- **GitHub uses the device flow** of a GitHub App that Sigo registers. The flow needs a public client id and no secret, and GitHub's MCP server accepts any valid token (GitHub's documentation, read on 2026-12-26). The owner chooses the repositories when installing the app. A pasted token stays possible.
- **Slack is not in the catalog.** Its MCP server admits only clients it approved. A Bot is reached from Slack as a chat app.

### A token is kept alive (P1)

- **Refreshed before use** when it is about to expire, by one request at a time for a connection. A new refresh token replaces the old one in the same write.
- **A `401` forces one refresh and one retry.**
- **`Reconnect` never keeps the name of an account that was not confirmed.** Where the service can say whose account a sign-in is and does not, the sign-in is refused; where it cannot, the connection has no account name.
- **Only the service saying the sign-in is gone** ends a connection in `reauth_required`: `invalid_grant`, or a `401` after the retry. A failed network request changes nothing.
- **A broken connection keeps its tools.** A call answers that the connection needs the owner, and the Bot does not lose the grant.

### What a tool may do

| Effect          | What it is                                | When it runs                                                      |
| --------------- | ----------------------------------------- | ----------------------------------------------------------------- |
| `read`          | Reads from the service                    | At once, with a grant of `read` or `write`                        |
| `secret read`   | Reads something that may be a secret      | Asks every time, with a grant of `read` or `write`                |
| `own write`     | Changes something that is the Bot's       | At once with `write`; asks first when the turn holds outside text |
| `external send` | Reaches other people, or cannot be undone | Asks every time, with `write`                                     |

- **Nothing is chosen when connecting.** The grant has three levels, `Off`, `Read only` and `Read and write`, and the rule above decides the rest. The switch that made the Bot ask before its own writes is removed.
- **A catalog server's tool is `read` when the server marks it read-only,** or `secret read` when the catalog entry lists that tool as one that may answer with a secret; `own write` when the catalog entry lists it, and `external send` otherwise. Its tools follow the server as it changes them; the owner reviews nothing.
- **A secret that a Bot reads cannot be taken back:** it stays in the conversation and has gone to the model. A question costs one tap (P1), so such a tool asks even with `Read only`. The rule is for a tool, not for its arguments. Decided on 2026-12-27.
- **An owner-added server is believed in nothing.** The owner reviews its tools once, each starts as `external send`, the reviewed list is frozen, and a tool that changes waits for a new review, as today.
- **Every description a server sends is outside text** to the model, a catalog server's too.
- **An Outside conversation gets less** ([ADR-0105](./0105-outside-conversations.md), [ADR-0109](./0109-chat-apps.md)): no connector tool in a group set to `Answer only`, every `read` the Bot is granted in a group set to `Can read`, and never a `secret read` or a write. The policy takes the kind of conversation as one more input.

### Tools are found, not listed

- **The model is given the Bot's connections and three tools:** one that finds tools by what they do, one that calls a tool of a connection, and one that asks the owner for a service that is missing. It is never handed every tool of every server.
- **One path for every connector and every model driver,** with no number of tools below which they are listed instead. A service's first use in a turn costs one more step. A model behind an API key or a custom endpoint gets its tools in the request, and a CLI through the MCP bridge. A model that takes no tools still answers: a request with tools that is refused is sent once more without them.
- **The list of connections is in the system prompt:** service, account, access and state, without the ones that are `off`.
- **A search matches every word or nothing** (P1): the name, the description, the parameters and the service. Up to six tools come back with their whole definitions, and more by name. When nothing fits, the answer says so and names the services it looked at.
- **An answer longer than 64 KB is cut** and says so, for every driver.
- **The policy is applied when a tool is called.** A search only names the effect of each tool, so the model knows that a `secret read` or an `external send` asks.
- **What a search returns does not taint the turn.** It stays inside a fence, and only a catalog service or a server that the owner reviewed wrote it. Otherwise every `own write` would ask, since a search comes before each. What a tool answers taints, as before.
- **The parameter descriptions of an owner-added server are left out,** because the review does not show them either.
- **The Host daemon keeps the tools of a catalog server for 10 minutes.** It reads them again sooner when the server says that they changed, when a call fails, and when a tool that is called is not among them. It hears that notice only beside the answer to a request of its own; it holds no stream open for it. Within that time a call goes by the effect the server last gave the tool.
- **The tools of an owner-added server are still read before every call,** so one that changed never runs before its review.
- **Linear alone lists 150 tools in 540 KB of definitions** (seen on 2026-12-26), more than a model's context holds beside a conversation. It marks 49 of them read-only and every other one destructive, so a server's marks tell reads from writes and nothing more.

### When a connection breaks

Each state names what to do next (P1).

| State              | Shown when                                    | Action      |
| ------------------ | --------------------------------------------- | ----------- |
| `Connected`        | The last use or refresh worked                |             |
| `Sign-in expired`  | The service says the sign-in is gone          | `Reconnect` |
| `Not reviewed`     | An owner-added server was never reviewed      | `Review`    |
| `Changed`          | An owner-added server changed a reviewed tool | `Review`    |
| `Computer offline` | Seen from another device                      |             |

- **The Bot asks once.** The first call that meets a broken connection raises one card in the Bot conversation, and the Bot is `Needs you`. Later calls add none. After `Reconnect` the card is gone and the turn goes on from where it waited. `Not now` lets it go on without the service, and it does not ask again in that turn.
- **A Routine that meets it with nobody there** sends one push, and none again for 24 hours.
- **A Bot that needs a service it does not have** shows a card to connect it, in the conversation.
- **`Turn off`, in a Bot,** sets that Bot's grant to `off`. The connection and the other Bots are untouched.
- **`Disconnect`, in computer settings,** deletes the tokens from the computer with every grant, and then asks the service to revoke them. No answer of the service, or none, keeps a token on the computer. It first names the Bots that use the connection.
- **A moved Bot leaves its tokens behind,** as its webhook secret does (ADR-0030). Its connections wait in `Sign-in expired` on the new computer.

### Add by URL

- It signs in by the discovery above, by one pasted bearer token, or not at all. A server may let everybody in and ask who calls only when its tools are listed or called, so the Host daemon looks that far; it calls a tool that no server has.
- **The Bot knows it by the host of its address.** What a server calls itself is outside text, and only the owner reads it.
- **It is saved before its review,** as `Not reviewed`, because signing in leaves the page that would hold it. No tool runs until the owner allows them, and `Cancel` removes it (SIGO-1361).
- **The same address is the same connector.** Adding it again signs in again and keeps its grants and its review.
- **Not in it:** request headers the owner sets, and servers started as a local command.

### A Routine condition no longer reads a connector (P3)

- **A `Condition` trigger reads a repository and nothing else.** The connector source is removed from the form, the protocol and the store.
- **It never worked in the Rust Host daemon:** every check of one answers that the connector port is not configured. It also named a tool written by hand and a value in its answer, and both go away.
- **A Routine that has one is turned off** by the migration, and says why.
- **Watching a service** is a `Schedule` whose Bot looks with its connector tools, or a `Webhook` the service sends.

### Plans

The limit `Custom MCP servers` of ADR-0046 counts owner-added servers only. A connector from the catalog is not counted on any plan.

The Host daemon asks a port for the plan of the owner. Until there are subscriptions it answers that there is no limit, as Workspaces do ([ADR-0045](./0045-workspace-identity-key-aliases-and-membership.md)).

### Contracts (P4)

- **`sigo.connectors.v1` is replaced by a new version.** It loses the client id and the address overrides of the OAuth request, the grant's switch for own writes, and the first-party manifest. It gains the catalog entry, the sign-in by device code, and finding a tool. An older client is told to update.
- **`bots.sqlite` gets one migration.** A connection to GitHub, Linear or Sentry becomes a connection to the catalog entry in `Sign-in expired`, with its grants kept and its old token deleted: a token for a service's REST API is not known to work with its MCP server. A Slack connection is removed with its grants. Owner-added servers keep their reviewed tools.
- **`sigo.routines.v1` loses the connector source of a condition,** and the same migration turns off the Routines that have one.

### In Sigo

- Bot settings show `Connectors`: a row for each connection the Bot uses, with its state and action, and `Add`.
- `Add` opens the catalog: a search field, categories, `Add by URL`, and a row for each service.
- Computer settings list the connections of the computer.
- The boards are drawn before any UI is built ([design index](../design/README.md)).

### Order

1. **The Host daemon:** signing in, refresh, the catalog file, finding and calling tools, the new protocol version, the migration, and the removal of the tools written by hand.
2. **Web and Desktop,** after their boards.
3. **GitHub,** once Sigo's GitHub App exists.
4. **Mobile:** the list and its states, `Turn on` and `Turn off`, `Reconnect`, and the cards. Adding a connector from a phone comes after.

The first services tried are those the owner has accounts for: GitHub, Linear, Sentry, Notion, Vercel and Cloudflare.

## What this gives up

- **A catalog server is believed when it calls a tool read-only.** A vendor that marks a write as a read lets it run without a question, and so does a read that shows a secret when neither the vendor's description nor the catalog says so.
- **Most writes ask every time,** because only the tools the catalog lists are `own write`.
- **A new service waits for a release,** though it is one entry.
- The first use of a service in a turn takes one more step.
- **Every connection made before this is signed in to once more.**
- A Bot can no longer be given the Slack tools.

## Considered options

- **A sign-in that belongs to one Bot**. Rejected: five Bots on six services are thirty sign-ins and thirty places for a token to expire. Its one gain, a different choice at sign-in for each Bot, is kept by allowing several connections for one account.
- **A connection every Bot may use at once.** Rejected: a new Bot would hold the owner's write access before the owner gave it anything, and a Bot can be spoken to from a group.
- **OAuth apps registered by Sigo, with their secrets on Sigo's servers** (berth). Rejected: the servers would exchange every code and could mint tokens for the owner's accounts, which ADR-0030 rules out.
- **Keep the tools written by hand and add more.** Rejected: each service is code in two languages that follows an API the vendor already publishes as an MCP server.
- **A catalog sent by Sigo's servers.** Rejected above.
- **A broker such as Composio.** Rejected: tokens and calls would pass through a third party.
- **Have the owner review the tools of catalog servers too.** Rejected: dozens of tools for each service, and the catalog is the review.
- **Hand every tool to the model, or do so below some number.** Rejected: a few services are hundreds of tools, and a threshold is a second path to test.
- **Rebuild the connector condition on MCP:** call a read tool on a schedule and take a number from its answer. Rejected: a condition is a check that needs no model, and what an MCP tool answers is mostly text for one. A condition on one named figure of one service can come when someone needs it.
- **Redirect to a port on the computer**. Rejected above.
- **A GitHub OAuth App.** Rejected: one scope opens every repository of the account, and GitHub recommends a GitHub App for this.
- **GitHub through the `gh` on the computer**. Rejected: it exists only where the owner installed and signed in to it, and it is outside the grant and the policy.

## Routine connection failures

The initial Routine turn runs unattended. Missing access ends the hit with the service name and a next step in Connectors. This follows the same once-per-Routine notification window of 24 hours as model failures ([ADR-0122](./0122-a-routine-hit-starts-its-own-conversation.md)). An owner message still waits on its connection card.

## Open

- **Tried with a fake service only:** the redirect through the account service (SIGO-1356).
- **Tried with the owner on 2026-12-26 (SIGO-1367):** GitHub's MCP server takes a token from the device flow of a GitHub App, also after a refresh without a client secret. A refresh ends the old access token at once.
- **Tried with the owner on 2026-12-26 (SIGO-1366):** Sentry, Notion, Vercel and Cloudflare sign in through the account service with a registration of their own and no code for one service. Each listed its tools and answered one read-only call.
- **Seen on 2026-12-27:** GitHub, Vercel, Sentry and Cloudflare still answered the morning after the sign-in, each with a credential written anew without a Reconnect by the tester.
- **Not tried yet:** naming the client by a metadata document, an end of the sign-in with those four, a refresh with Notion and Linear, and what a GitHub token reads before the owner installs the app on repositories. Each is tried before its part is built.
- **Which tools of each service are `own write`.** The list is written with each catalog entry, with its reason. Vercel has none, so each of its 147 changes asks. Cloudflare marks neither of its two lookups as read-only, so its list names them.
- **Which read-only tools show secrets.** Vercel's entry lists four, from the descriptions its server sends. No other service of the catalog describes such a tool. Vercel's tools for drains, webhooks, storage stores and integrations do not say whether an answer holds a secret, and nobody has looked.
- **Not measured:** how well a model finds the right tool through search, by driver.
- **Antigravity gets no tools of Sigo.** Its CLI takes MCP servers only from the user's own settings, so the bridge does not reach it (`agy` help, read on 2026-12-27; not tried in a turn).
- **Later:** servers started as a local command, request headers for owner-added servers, and adding a connector from a phone.
