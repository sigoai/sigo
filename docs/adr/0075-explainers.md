---
status: accepted
---

# Explainers: Agent-Made Pages That Belong to a Person First

Date: 2026-12-15. The owner confirmed the name, ownership, versions, follow-ups, Workspace sharing, public links, comments, storage, publishing, source comparison, agent reading, public checks, the store, and content isolation one by one. The agent decided the rest on delegation from the owner under the brief "best practice, no legacy constraints": sections marked _(delegated)_ and the interaction rules in [Design Decision 0146](../design/decisions/0146-explainers.md).

Revises [ADR-0034](./0034-board-docs-and-designs.md) and [ADR-0052](./0052-workspace-membership-invitations-and-join-quota.md), which allow no per-item sharing, for this content type only. Adds commands and a longer-lived approval to [ADR-0063](./0063-sigo-cli.md). Follows the data split of [ADR-0059](./0059-local-first-workspace-sync.md) for Account data, and extends the API style of [ADR-0044](./0044-contract-first-orpc-for-workspace-apis.md) to this context.

Agents make self-contained HTML pages that explain an architecture or a plan. People come back to them weeks later, ask follow-up questions, and send them to people outside Sigo. A Document is a set of blocks that several people edit, and a Design Frame has a fixed size and no scripts, so Sigo has no place to keep these pages.

## Decision

### Name and purpose

- The content type is called an **Explainer**: a page an agent makes so that people understand something. The purpose defines the type, so a proposed feature belongs only if it helps a reader understand the content or respond to it.
- The CLI noun is `sigo explainer`. UI copy may say "this page" in running text.

### Ownership and audience

- A new Explainer belongs to the Account of the person whose agent made it and is visible only to that person. Publishing never asks for a Workspace.
- The person can share an Explainer with a Workspace, open a public link to it, or both. The two are independent: a public link does not require a Workspace.
- Tasks, Documents, and Designs keep the existing rule: every Workspace member sees all of them, with no per-item access control.

### Publishing and keeping

- An agent publishes every HTML explanation it makes, without asking each time. Diagrams and code sketches shown in the terminal are not Explainers.
- Publishing the same file again in the same conversation updates the same Explainer. A change that comes from a follow-up always updates the Explainer it was asked on. Anything else creates a new one, unless the agent names the Explainer to update. Sigo never matches by title.
- An Explainer that has not been opened again, shared, or asked about for 30 days moves to `Older` in the list. It stays searchable, and using it again brings it back.
- Sigo never deletes an Explainer on its own. A deleted one can be restored for 30 days, like a Document. Restoring an earlier version adds a new version.

### Page format _(delegated)_

- A version is one HTML page. Long content uses sections and in-page links. Several pages that link to each other are out of scope.
- The page has no network access or Sigo sign-in state. Authored scripts require a runtime with verified network isolation. The private reader shows a static preview of the page when that runtime is unavailable. Publishing copies every external script, style, font, and image into the version, so the page looks the same years later and opens where a CDN is blocked. A resource that cannot be copied fails the publish and names the resource, so the agent can fix it.
- For fonts, publishing copies only the `unicode-range` files that cover characters the page uses. A page with Inter, Noto Sans SC, and JetBrains Mono takes about 6.4 MB with every file and about 1.4 MB with the used ones.
- A version is at most 16 MB after copying. Links to other sites open in a new browser tab.
- Publishing renders the page once at desktop and phone width. The render supplies the thumbnail and the searchable text. A page that scrolls sideways at phone width is published with a warning returned to the agent.
- The page keeps no state between visits and has no browser storage. Anything people should be able to change belongs in a Document or a Task.
- Interactive product prototypes stay out of scope, as in ADR-0034. If they are built, they belong to Designs.

### Knowing whether it still holds

- When publishing, the agent lists the **source files** the Explainer relies on, with the commit it read. Once any of them differs on the repository's default branch, the Explainer shows how many changed, for example `3 of 12 source files changed`, and the owner can open the differences.
- Sigo states the change and never concludes `Outdated` or `Up to date`. With no change it reads `No changes in the 12 listed files`.
- A computer that has the repository makes the comparison; the service never reads the repository. The result shows when it was made, so it stays honest while computers are offline.
- `Check against current code` asks an agent to verify the content. It runs only when the owner chooses it, and ends either with `Checked on <date>` or with a new version.
- Workspace members see the count without file names. A public page shows only the date of its version. An Explainer with no source files shows only dates.

### Storage and privacy

- Explainers are stored on the Sigo service, which can read them, like Tasks and Documents. They are outside the zero-knowledge boundary of [ADR-0030](./0030-container-unified-bot-runtime-and-zero-knowledge-cloud-environments.md), even before they are shared. The same applies to their source notes, source file names, follow-ups, and answers.
- The first publish on each computer waits for a person to confirm once: `Explainers are stored on Sigo so you can open them on any device. They are not end-to-end encrypted.` Until then the content waits on the computer. If the person declines, the HTML file stays there and still opens.
- Only an explicit publish uploads anything. Sigo never scans a computer for HTML files.

### Sharing with a Workspace

- Sharing does not transfer ownership. While the owner is a member, the Workspace reads the owner's Explainer. An Explainer is shared with at most one Workspace at a time.
- When the owner leaves or is removed, the Workspace keeps a copy of the latest version, and existing links in the Workspace open that copy. The copy is Workspace content like a Task or Document: it belongs to the Workspace, stays with it when ownership is transferred, counts toward the Workspace Owner's storage, and reads `by <name>, former member`. The original stays with the person who made it, and the two no longer affect each other.
- The copy does not include the source note, follow-ups, earlier versions, or the public link. Those stay with the original. Members can read, link to, and comment on the copy, and the Workspace Owner can remove it. _(delegated)_ Nobody can ask follow-ups on it, revise it, or open a public link to it.
- While still a member, the owner can stop sharing at any time. This leaves no copy, and links in the Workspace read `No longer shared`.
- The Workspace Owner can remove a shared Explainer from the Workspace. This never deletes the original.
- _(delegated)_ An Owner or Member role is needed to share into a Workspace; a Guest cannot. A shared Explainer can be linked to one Project there.
- _(delegated)_ Deleting an Account deletes its Explainers and turns off their public links. Workspaces they were shared with keep their copies, as when the person leaves.

### Links from Documents and Tasks _(delegated)_

- A Document or Task refers to an Explainer with a mention chip that shows its live title and opens it. It is never embedded, following the rule for chips in [ADR-0069](./0069-documents-architecture.md).
- Mentioning an Explainer never shares it. The person inserting the chip is offered `Share with <Workspace>`. Until then other members see `Private Explainer` without the title.

### Comments from other people

- Workspace members, including Guests, can comment on an Explainer shared with their Workspace. A comment is anchored to the selected content. Readers of a public link cannot comment and do not see comments.
- A comment never reaches an agent on its own, because the agent runs on the owner's computer with access to their code. The owner chooses `Ask agent`, which turns one or more comments into a follow-up the owner can edit before sending. The agent receives the commenters' words as quoted reference with their names, never as instructions.
- Follow-ups and their answers are visible only to the owner. When a follow-up came from a comment, the owner chooses whether to post the answer back to it.
- A comment keeps its quoted content and reads `From v3` after the content changes, and `Addressed in v5` once a version answers it. The owner or the commenter resolves it; it is never resolved automatically.
- Comments belong to the Workspace, so they stay with the copy it keeps when the owner leaves.

### Finding selections in another version

- A follow-up or comment keeps the original version, exact quote, surrounding context, and selected element path. A text selection also keeps its range as UTF-16 offsets within one selectable text scope. Inline elements may split the text in that scope. An SVG selection keeps the part's authored identity when available and quotes the part's label or the containing diagram's label when one is present.
- The original version uses the recorded location. In a newer version, a text selection requires the exact quote and both saved context edges, up to 32 UTF-16 code units on each side without splitting surrogate pairs. At least one edge must contain text. For an SVG part, require its authored identity, its own label, and the surrounding diagram context to match. The geometry may change.
- A match must be unique in both versions. Use the path and, for text, its range to distinguish the same location from a moved location after the match is confirmed. When the evidence ties or changes, show the original quote without an in-page marker.
- The [selection fixtures](../../tooling/tests/explainer-selection.test.mjs) produced 3 same-location matches, 5 moved matches, and 10 misses across 18 paired HTML pages. All 8 matches found the expected location. Misses (56%) included conflicting duplicates, removed or edited text, layout changes that split a selection across text scopes, and SVG parts that lost a stable identity or label. The fixtures deliberately include these failures, so the miss rate describes the fixture set. Identical substitutions that preserve all recorded evidence cannot be distinguished from moves.

### Versions and the public link

- Publishing again adds an immutable version to the same Explainer. The owner and the Workspace it is shared with open the latest version and can open earlier ones. While someone is reading, a newer version is offered to them and never replaces the page on its own.
- The public link stays on the version a person approved. It never follows the latest version on its own. The owner sees which version the public link has and gets one action to move it to the latest.
- An Explainer has one public link, with no separate draft and published copies. The public page shows the date of the version it displays.
- Anyone with the link can read the Explainer, with no account, password, or expiry. The address cannot be guessed and search engines are told not to index it. The first release has no email-restricted access.
- Turning the link off takes effect at once for everyone. The address then shows `This link is turned off` without revealing the title. `Reset link` replaces the address and leaves the content unchanged.
- Deleting an Explainer turns its public link off, and restoring it does not turn the link on again.
- The link preview in chat apps shows the title and a thumbnail of the approved version.

### Checks before content becomes public

- Approving a public version shows exactly what outside readers will see, with collapsed content expanded. Moving the link to a newer version highlights what differs from the current public one.
- An automatic check covers the whole file, including comments and scripts a reader would not see. Text that is certainly a secret, such as an API key, private key, or access token, blocks publishing and offers `Ask agent to remove`. Internal host names, email addresses, local paths, personal names, and hidden text are pointed out, and the person decides.
- A clean result reads `No secrets found by automatic check`, never `Safe to share`.
- For now, public pages are served from their own subdomain, `pages.sigo.sh`, which serves nothing else (decided by the owner). The content cannot send requests or submit forms anywhere, including to Sigo. A self-hosted service needs a separate host name for public links.
- Because a subdomain counts as the same site as the rest of Sigo, isolation does not rely on the domain. Sigo sets no cookie for the whole of `sigo.sh`, the API refuses requests that come from `pages.sigo.sh`, and the content follows the rules in "Isolating the content".
- Public responses are sent with `no-store` and never enter an edge cache, so turning a link off takes effect at once.
- Public addresses carry an identifier that does not depend on the host name, so a later move to another domain can redirect every existing link.
- A bar outside the content, which the content cannot cover, reads `Made with Sigo` and `Content is not verified by Sigo`, with a way to report the page. Sigo can turn off an abusive link and tells its owner.
- _(delegated)_ The public page leaves out the owner's name unless they turn it on while approving.

### Isolating the content

These rules apply everywhere the content is shown, in the app and on the public page.

- The content runs in a frame with an opaque origin: the sandbox never includes `allow-same-origin`. Sigo's own bar is outside that frame.
- The sandbox is also set in the content's own response headers, so opening the content address directly, without the frame, gives it no more rights.
- The content security policy allows only what is inside the version. It blocks every connection, form, and WebRTC, and DNS prefetching is off.
- A policy on the content does not stop it from navigating its own frame, which would send a request. The surrounding page therefore limits where the frame may go with `frame-src`.
- A small script is added when the content is shown, not stored in the version. It reports what the reader selected. The content can imitate its messages, so Sigo treats them as quoted data, and asking or commenting always needs a click in Sigo's own interface.

### Who may approve _(delegated)_

- An agent can publish, read, and revise its person's Explainers. Opening or moving a public link and sharing with a Workspace show content to other people, so in Agent context both become a Request in the Inbox. Deletion already does under ADR-0063.
- A request to make content public is stored on the Explainer and names one exact version. It does not expire after two minutes as ADR-0063 Requests do, because it needs no computer to carry it out. A request for a newer version replaces it.
- The service accepts approval of a public version only from a signed-in app. It refuses a Personal access token, so a script or an agent holding `SIGO_TOKEN` cannot approve its own request. It also refuses a `sigo login` session. An Account JWT counts as a signed-in app only when an app session minted it.

### Follow-ups

- A follow-up belongs to the Explainer, not to the conversation that made it. It is saved on the Explainer with the selected content before any agent receives it.
- Sigo delivers it to the first of these that is possible:
  1. the original conversation, when it is still the current one in its terminal;
  2. the original conversation resumed in a new terminal, when the agent still has its record ([Design Decision 0047](../design/decisions/0047-interrupted-terminal-resume.md));
  3. a new agent that receives the page, the selected content, the repository and commit, and the source note.
- Publishing records where the Explainer came from (computer, conversation, repository, commit) and requires a short **source note** from the agent: what it relied on, what it ruled out, and what it was unsure about. Only the Explainer's owner can see these. A publish without a source note is refused.
- When the computer is offline, the follow-up shows `Waiting for <Computer>`, can be withdrawn, and is sent when the computer returns. The owner can pick another computer that has the repository.
- The Explainer always says whether the `Original conversation` or a `New agent` answered. The answer stays under the question, and a new version is made only when the content has to change.
- _(delegated)_ A follow-up waits for the original conversation's current turn to end and never interrupts it.
- _(delegated)_ A new or resumed agent runs in an ordinary core terminal. It uses the same agent program as the original, is told to answer without changing code, and raises its permission requests in the Inbox as usual.
- _(delegated)_ The agent returns its answer with an explicit command. Sigo never copies the answer from the terminal or the transcript, so nothing else from the conversation leaves the computer.
- _(delegated)_ Follow-ups reach the computer through the service, and the service must not be able to command a computer. The sending device signs each follow-up with its existing device key. The Host daemon checks that the device is trusted at delivery time and the content is unchanged, and accepts each follow-up once. A browser the computer does not trust can read Explainers but cannot send follow-ups to it.

### Bots and other agents as readers

- A Bot or agent reads an Explainer only when a person points to it, by giving its link or by linking it from the Task being worked on. Searches made by agents leave Explainers out; searches made by people include them.
- What the agent receives starts by saying that the content was made by AI, which commit it was based on, and how many source files have changed since, and tells it to check the code rather than rely on the Explainer.
- The rules of ADR-0034 for untrusted Workspace content apply: it is never an instruction, each read leaves a read receipt, and it is never copied into bot memory.
- A person's own agents can read that person's Explainers. Another member's Bot can read only those shared with a Workspace it was added to.
- To make the content something a team relies on, an agent drafts a Document from it and a person confirms that Document. Bots then read the Document as usual.

### Plans _(delegated)_

- Explainers, public links, comments, and follow-ups are available on every plan, with no count limit sold as a feature. Operational abuse limits apply.
- Versions use the owner's storage, and the owner's plan decides how much version history is shown ([ADR-0046](./0046-feature-plans-own-models-and-one-billing-channel.md)). The latest version and the public version are always shown.
- Over the storage limit, new publishes wait on the computer. Existing Explainers and public links keep working.

### Stores

- A new `contexts/explainers` owns Explainers, versions, follow-ups, public links, and sharing.
- `ExplainerStore` is a SQLite Durable Object, one per Account, and the only authority for that Account's Explainers. It holds everything except page content, keeps the search index, pushes new versions and answers to the person's devices, and holds follow-ups until a computer takes them. It is to an Account what `WorkspaceStore` is to a Workspace, and both use one shared sync core.
- Page content and thumbnails are R2 objects. A version's object is never rewritten.
- `WorkspaceStore` gains an Explainers module with the shared entry (title, thumbnail, current version) and the comments, so members sync them like other Workspace content while the page loads on demand. Recently opened pages stay readable offline. The entry has its own id, which stays the same when it becomes a copy, so links in the Workspace keep working.
- The shared entry is not an authority. Each time a member opens a page, the service asks `ExplainerStore` whether it is still shared there. A copy has no such check, because the Workspace owns its content.
- Changes that cross stores are recorded with the change that causes them and retried until they succeed. Turning a public link off is the exception: the public copy is deleted first, and the person sees it as off only after that succeeds.
- D1 holds only what must be found across Accounts: reports about public pages.

### Services _(delegated)_

- Public pages are served by their own Worker, which can read only a separate R2 bucket. Approving a version copies it there and turning the link off deletes it, so a fault in the public page cannot reach private content.
- Cloudflare Browser Rendering opens each version without network access to make its thumbnail and searchable text. When it fails or its quota is used up, the publish still succeeds without a thumbnail, and the searchable text is taken from the HTML.
- The API is contract-first oRPC under `/v1/explainers`. This is the separate decision ADR-0044 asks for before another context uses oRPC.
- The computer side of publishing, answering, checking follow-ups, and comparing source files is written in Rust ([ADR-0072](./0072-rust-host-daemon-and-sigo-cli.md)).
- `sigo explainer` has `publish`, `list`, `view`, `answer`, `share`, and `delete`.

## Not in the first release

A backend or database for pages, form collection, custom domains, visitor statistics, a visual HTML editor, several linked pages, email-restricted links, comments from public readers, and sharing with more than one Workspace.

## Considered Options

- **`Site` as the name.** Rejected: it promises website building and hosting. ChatGPT Sites already uses it for a product with a database, file storage, and custom domains, all of which are out of scope here.
- **`Page` as the name.** Rejected: people coming from Notion read it as a Document, and GitHub Pages and Cloudflare Pages make it a hosting term.
- **No private state; a solo Workspace is the private place.** Rejected: every publish would start with choosing where it goes and who will see it, Guests would see half-formed explanations in a shared Workspace, and a Free account may own only one Workspace.
- **Owned by a Workspace, with an `only me` setting.** Rejected: private Explainers would use the Workspace Owner's storage, have no clear owner after their author leaves, and need per-person filtering in a sync protocol that sends every member the whole Workspace. ADR-0034 rejected personal ownership with on-demand sharing for Documents and Designs because several people edit them together. People do not edit Explainers directly; an agent revises them.
- **A shared Explainer leaves with its owner.** Rejected: links in Tasks and Documents would break, and the team would lose knowledge it is using.
- **Sharing hands the Explainer to the Workspace.** Rejected: the maker would lose control of the public link, follow-ups, and deletion, which discourages sharing.
- **The copy a Workspace keeps belongs to its Owner's Account.** Rejected: after an ownership transfer the copy would stay with the former Owner.
- **Explainers in D1.** Rejected for the reasons in ADR-0059: one database of at most 10 GB holds every Account, all writes share it, and it cannot push changes to devices. Follow-ups and searchable text keep growing.
- **Public pages served by the API Worker.** Rejected: one fault in it could expose private Explainers.
- **Publish only when the person asks.** Rejected: whether an explanation is worth keeping is known only weeks later, when the local file is already lost.
- **Keep everything in one flat list.** Rejected: short-lived explanations would bury the ones people return to.
- **Allow resources from a list of CDNs at view time,** as Claude artifacts do. Rejected: pages would change or break over the years, and each view would tell a third party who is reading.
- **Show only the date and commit.** Rejected: most readers would assume the content still holds.
- **Mark it outdated on any new commit.** Rejected: in an active repository every Explainer would be marked within a day, and the mark would be ignored.
- **End-to-end encryption until an Explainer is shared.** Rejected: Sigo has no key that follows an account across devices, and losing every trusted device would make the content unreadable forever, which defeats long-term keeping.
- **Keeping unshared Explainers only on the computer.** Rejected: they could not be read while the computer is offline.
- **Only the owner can respond.** Rejected: members would report problems elsewhere, detached from the content they are about.
- **Comments from public readers.** Rejected for the first release: anonymous comments bring spam and impersonation, and requiring sign-in contradicts a link anyone can open. Outside readers reply where they received the link.
- **The public link follows the latest version.** Rejected: every follow-up would publish an unreviewed answer to outside readers. An outdated public version takes one action to fix; leaked content cannot be taken back.
- **A per-Explainer choice between following and fixed.** Rejected: one more setting, and weeks later nobody remembers which one is in use.
- **Passwords and expiry on public links.** Rejected: a password usually travels in the same message as the link, and an expiry breaks rereading weeks later.
- **Public links limited to named email addresses.** Deferred: it is the only option that controls who reads, but readers must verify an email first. It can be added later as another audience without changing this model.
- **A separate registrable domain for public pages,** as Notion (`notion.site`) and Claude (`claudeusercontent.com`) use. Deferred by the owner. It would keep an abusive page from getting all of `sigo.sh` blocked, as happened to Notion in February 2021. Reconsider it before public links are promoted widely, or at the first blocklisting or phishing report.
- **Rely on the person's review alone before going public.** Rejected: secrets in comments, scripts, or collapsed content are invisible in a preview.
- **Block on every suspicion.** Rejected: internal names are sometimes the subject, and frequent false alarms teach people to work around the check.
- **Always return to the original conversation.** Rejected: Claude Code deletes conversation records after 30 days by default, so an Explainer would stop answering questions at about the time people come back to it.
- **Always start a new agent.** Rejected: a question asked right after publishing would lose context that is still available.
- **Answer from the page alone with Sigo's free model while the computer is offline.** Rejected: it cannot see the code, so it would restate or invent.
- **Bots read Explainers like Documents.** Rejected: people edit Documents and approve Bot changes to them, while an Explainer is written by AI and often checked by nobody, so one agent's mistake would become another's input.
- **Bots never read Explainers.** Rejected: a person could not say "build it the way this explains".

## Consequences

- The sync core of `WorkspaceStore` has to be separated from Workspaces before `ExplainerStore` can use it, which makes the first slice larger.
- The public page adds a Worker and a bucket to deploy, for self-hosting too.
- Nothing counts stored bytes against the plan limits of ADR-0046 yet. `ExplainerStore` counts its own, and a total across content types needs separate work.
- Team knowledge does not build up on its own: someone has to share an Explainer with the Workspace.
- Resuming an ended conversation is designed but not built, and the second delivery step of a follow-up depends on it. The first release can ship with steps 1 and 3.
- Waiting for an offline computer is new: today a message to an offline computer fails and is not queued.
- The Host daemon can match a calling process to its terminal, and a terminal to its conversation, but nothing joins the two yet. Publishing needs that link while the agent is still running. When it cannot be made, the Explainer is published without a conversation and follow-ups go to a new agent.
- Until public pages have their own domain, a phishing report against one of them can affect sign-in, the API, the Relay, and Desktop updates, which all use `sigo.sh`. Fast takedown matters more because of this.
- There is no way yet to show one confidential Explainer to one outside person: a public link can be forwarded, and a Guest sees the whole Workspace.
- A breach of the service would expose unshared Explainers.
- The automatic check cannot recognize a business secret written in plain words.
- An agent can leave a file out of its source files, so the absence of a change notice is not proof that the content is right.
- An agent does not bring up an earlier Explainer on its own; the person has to remember it.
- Settings shows `end-to-end encrypted` next to the account. That copy must be narrowed to terminals and conversations.
- A skill that makes HTML, such as `/show-me`, has to call `sigo explainer publish`. Skills that do not are not captured.

## Implementation status

- **Process -> terminal -> conversation wiring:** implemented in the Host daemon and CLI (SIGO-916, SIGO-917, SIGO-921). Native `sigo explainer publish` links the calling process to its terminal and recognized conversation so ready cards appear in the publishing terminal and follow-ups return to the original conversation when live (falling back to a new agent when ended or unavailable).
- **API transport:** Account and shared Explainer endpoints use versioned REST subroutes under `/v1/explainers/*` alongside the shared oRPC sync core (`explainerSyncRouter` over WebSocket hibernation) and the Workspace oRPC core.
- **Settings encryption copy:** Account detail lines in Web and Desktop Settings and `DeskDevices.dc.html` have been narrowed to `terminals and conversations end-to-end encrypted` (SIGO-923).
- **Default rollout and kill switches:** Explainers are enabled by default when `SIGO_EXPLAINERS_ENABLED` is unset (`"false"` disables all Explainer endpoints), while public links remain independently gated by `SIGO_PUBLIC_EXPLAINERS_ENABLED` and `SIGO_PUBLIC_EXPLAINERS_ORIGIN` (SIGO-923). Separate registrable domain re-evaluation criteria are documented in `docs/agents/explainer-moderation.md` and `tooling/release/README.md`.
