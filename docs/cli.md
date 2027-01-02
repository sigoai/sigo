# Sigo CLI

Run `sigo --help` to see the commands, or `sigo COMMAND --help` for arguments and examples of usage. Bare `sigo` shows the local Host daemon and recorded account link without contacting the Service. `sigo status` verifies a linked account against the Service and records a confirmed unlink.

`sigo daemon run` serves the Local workbench in the foreground. It releases the state directory lock on SIGTERM or SIGINT. Existing service files using `sigo start` can continue to use that hidden alias. New service files should use `sigo daemon run`.

## Account sign-in

`sigo login` opens your browser to sign in and saves the credential in the OS keychain for the selected Service and state directory. In a terminal it offers to link this Computer after sign-in. Run `sigo computer link` if you want to link it later. For a one-time link, use `sigo computer link --device-code` or `sigo computer link --token` (reads stdin when passed without a value). If another running Sigo is already linked as this Computer, the command explains it and asks before it replaces that link. Without a terminal, pass `--replace`.

`sigo whoami` reports the active account and Service. In CI, set `SIGO_TOKEN` to a Personal access token. It takes precedence over a stored credential and remains in the process environment. To explicitly save a Personal access token as a CLI credential, unset `SIGO_TOKEN` and pipe the token into `sigo login --token`.

On Linux without Secret Service, Sigo reports when it saves a credential in a mode-0600 plaintext file under a private state directory. Other processes under your OS user, administrators, and backups may read the file. If no browser is available on the machine, use `sigo login --no-browser` and open the printed URL in a browser that can reach your Sigo Service. After signing in with your provider, approve CLI sign-in and return to your terminal. To link a headless Computer using the Device code flow, use `sigo computer link --device-code`.

`sigo logout` clears the stored CLI credential and its local Workspace replica, including the default Workspace. The Computer keeps its account link. If the signed-in account and the Computer link differ, sign in with the linked account or use `sigo unlink` to remove the local link by confirming a Device code for that account.

## Computers and devices

`sigo computer list` shows the account's linked Computers and their Relay online status, and marks development instances (`pnpm dev`) with `Development`; `--json` has `development`. `sigo computer view [computer]` shows one link. Refer to a Computer by its name, ID, or a unique prefix. Without a reference, `view` and `unlink` select this Computer when linked. `sigo computer rename [computer] <name>` changes the display name in your account. `sigo computer unlink [computer]` removes the selected link from your account and disconnects it from the Relay. For local recovery without CLI sign-in, use the Device code flow at `sigo unlink`.

Cross-Computer rename and all Computer unlink operations require the local Host daemon to authorize the change. The daemon can reach an offline Computer through its Account link. In daemonless Account mode, you can rename this Computer. Use the Device code flow at `sigo unlink` for local recovery.

Use `sigo computer connect <computer>` to connect to another Computer linked to the same account through a Secure channel over the Relay. A Computer requires approval for new devices unless its owner turned that off. In a terminal, the command then shows a verification code and waits. Check the code in that Computer's Devices settings or in `sigo device list` there, and approve the request once. The command continues by itself, shows a new code when a request expires, and stops on Ctrl-C. With `--json` or without a terminal, it returns `approval_required` with the code, so approve and run it again. The originating Host daemon shares a channel across commands and uses its existing trusted identity after a restart. `sigo device list --computer <computer>` reads the selected Computer's trusted devices and pending requests. Manage device trust on the selected Computer. `sigo device revoke <device>` ends a device's active sessions and blocks further access. The previous `sigo devices` spelling remains available as an alias.

Use `sigo computer update <computer>` to request a signed runtime update. A Computer service started with `SIGO_ALLOW_REMOTE_WRITES=0` refuses remote updates. The request confirms admission and `sigo computer connect <computer>` reports the active version. If the target reports `Update this computer`, run `sigo update` and restart the Host daemon on that Computer. See the [Secure channel cutover](./secure-channel-cutover.md) for maintenance of older releases.

## Terminals and Spaces

Run `sigo terminal list` or `sigo space list` to browse the local Computer and linked Computers, including their Remote machines. Use `--computer <name-or-id>` to limit the list. Local reads work without an Account link. Remote reads require the same Account and follow the selected Computer's device approval policy. When a list can load only some Computers, it shows the available rows and reports the remaining failures on stderr or in the JSON `issues` array.

Pass a reference from the list to `sigo terminal view <reference>` to print exactly the current screen returned by core. Use `sigo space open <reference>` to open the selected Space. See [Open in Desktop or Web](#open-in-desktop-or-web).

Use `sigo terminal attach <reference>` from a TTY to follow a live Terminal. It starts in Observing at the running Terminal's size. Your first input takes control. Sigo then sizes the Terminal to fit your local window. A brief disconnect resumes at the last rendered byte where the Computer retains it. If the connection drops before input is confirmed, Sigo reports that uncertainty.

An attach reference that explicitly selects a Hibernated Cloud Computer requests a wake through your linked Account. Sigo reports progress on stderr and waits up to 30 seconds for the selected Terminal. Press Ctrl-C to cancel the wait. If wake is denied, the Cloud allowance is exhausted, or the Terminal does not become ready, attach returns exit 10 with recovery guidance.

With `--json`, attach requires a TTY on stdin and writes NDJSON records to stdout. Decode the base64 `data` of each `terminal_attach_data` record in order to recover the terminal bytes. `terminal_attach_status` records carry control and connection state, including `waking` and `waiting_for_terminal` for Cloud attach. Errors use the standard CLI error envelope.

A Terminal reference uses `computer[:target]/space/tab.pane` and a Space reference uses `computer[:target]/space`. Use names, IDs, or unique prefixes, and percent-encode delimiters inside names. The CLI can infer omitted parts from the current pane or exact Git checkout. Terminals without a Pane still appear in the list with a selectable reference.

Use `sigo terminal send <reference> <text>` to write exact UTF-8 input to the live Terminal. Include any line endings in the argument. The Terminal receives no additional Enter key. Pass `--` before text that begins with a dash.

Use `sigo terminal exec <reference> -- <program> [arguments...]` to execute an argv in the live Terminal's current working directory on the selected Computer or Remote machine. Use an explicit shell executable when you need shell expansion. The command emits captured stdout and stderr on the corresponding streams and returns the program's exit status. Put `--json` before `--` for a single `terminal_exec` record with UTF-8 output, a nullable `exitCode`, `timedOut`, and `truncated`. A timeout after 10 seconds returns status 124. If a signal ends the program without an exit status, Sigo returns status 1. The serialized write operation is limited to 3,000 bytes and exec retains up to 512 KiB of combined output, giving stdout priority.

Cross-Computer Terminal writes are enabled by default for the CLI Host daemon. Set `SIGO_ALLOW_REMOTE_WRITES=0` on either Computer service to disable them. An unavailable Terminal returns status 1, and an offline Computer or core returns status 5. If the write outcome is uncertain, check the selected Terminal before trying again.

## Manage the Host daemon

The Host daemon supports macOS and Linux. `sigo daemon install` registers and starts a per-user service through launchd on macOS or `systemd --user` on Linux. The registration starts automatically at sign-in. On Linux, enable linger with `loginctl enable-linger "$USER"` where the Host daemon needs to start at boot and survive sign-out.

Use `sigo daemon start`, `stop`, `restart`, `status`, and `logs` to manage an installed service. `sigo daemon stop` turns the service off: it stays off after the next sign-in and after an update, until `sigo daemon start`, `restart` or `install` turns it on. The status is then `turned_off`. When macOS does not allow Sigo to run in the background, the status is `blocked` and these commands fail with `service_blocked`. Allow Sigo in System Settings > General > Login Items & Extensions. `sigo daemon uninstall` stops the service and removes its OS registration. It preserves local state, account links, and the last service logs. `sigo daemon status` reports the manager's process state. Use `sigo status` to check the account link and daemon instance.

The install selects a Service and a canonical state directory from `SIGO_SERVICE_ORIGIN` and `SIGO_STATE_DIR`. They default to `https://api.sigo.sh` and `~/.sigo`. Use the same values for later management commands. Use separate state directories to keep multiple Host daemons running. Relative paths or symlink aliases to the same state directory identify the same daemon for a given Service. The service uses the Computer's saved core selection or finds local core sockets when it starts in the user session.

### Install and update the CLI

Open Sigo Desktop once: it installs the `sigo` command at `~/.local/bin/sigo` together with its runtime. When new terminals do not find `~/.local/bin`, Sigo adds one line to the startup file of your zsh, bash or fish. Open a new terminal to use the command. When another program named `sigo` is there, Sigo keeps it, and **Settings > General** says what to do. **Remove Sigo from this computer** removes the command and that line ([ADR-0126](./adr/0126-the-sigo-command-comes-with-the-runtime.md)). Without Desktop, install `sigoai/sigo/sigo` from the Sigo Homebrew tap, or download and run the [standalone installer](https://updates.sigo.sh/cli/install.sh). Run `sigo --help` after installing. Homebrew initializes the runtime on the first invocation, outside Homebrew's installation sandbox.

The v1 Host daemon does not support Windows. On supported macOS and Linux systems, each channel uses the same executable release and installs the command as a symlink to `~/.sigo-host/runtime/current/sigo`, where `current` selects an immutable version directory. The Desktop installer authenticates the bundled runtime, and the Homebrew and standalone installers pin the bootstrap executable's digest before running it. A foreign file already named `sigo` is preserved. Use `--bin-dir` with the standalone installer to select another absolute directory.

Run `sigo update` to verify the signed release and install it. It verifies the manifest's Ed25519 signature and the executable's digest before staging the runtime. A running daemon keeps its supervisor and terminal state during promotion. If promotion fails, the previous version remains selected. A newer CLI also updates an older local daemon automatically on supported daemon commands. The original registered supervisor executable remains available for service startup. Development can launch the build output directly with `sigo daemon run`.

Every installer runs `sigo update --bootstrap` with its bundled executable. It installs that release unless the runtime store already selects the same or a newer version, and it repairs a selection whose version directory is missing, so a Computer never keeps an older runtime than the newest installer it has run. A signed release that uses the default state directory then runs that runtime as the service, as [ADR-0101](./adr/0101-one-os-managed-daemon-that-follows-desktop.md) defines:

- It registers and starts the service, and replaces a daemon that anything else started.
- A service that is turned off gets the new runtime and stays off.
- A newer daemon keeps running, because Sigo never downgrades it.
- When the new runtime does not serve, the service returns to the previous one and the command fails with `update_rolled_back`.
- Without a service manager for the user, such as in a container, it only selects the runtime.

Any other build or state directory keeps the daemon with whatever runs it. When a daemon is serving, it confirms the new release before the selection changes; when no daemon is serving, or the daemon stops while confirming, the new release is selected for its next start.

`sigo update --bootstrap --json` writes one JSON object per line: `update_progress` records with a `stage` and a `message`, then one `runtime_update` record, or an `error` record. `service` in `runtime_update` is `running`, `turned_off`, `newer_daemon` or `unavailable`, and is absent when the command left the service alone. When standard input is not a terminal, the command leads its own process group, so it finishes even if the program that started it quits.

`sigo version --json` reports the release an executable carries.

A managed daemon records each start in `daemon-health.json` in the state directory. After repeated failed starts it waits longer before each retry, up to five minutes. `sigo daemon start` and `sigo daemon install` retry a daemon that is waiting immediately.

The protected Desktop release pipeline builds and publishes the shared CLI feed. Configure `SIGO_RUNTIME_PUBLIC_KEY` as the release Ed25519 public key's base64url raw 32 bytes and `SIGO_RUNTIME_SIGNING_KEY` as the matching base64 PKCS#8 DER in the protected publish environment. The release uploads a versioned `sigo.rb` recipe for publication to the tap. The signing key is used only in the publish job. See [ADR-0062](./adr/0062-os-managed-host-daemon.md#runtime-store-and-worker-upgrade) for worker promotion.

## Workspaces and Tasks

Run `sigo workspace list` to see your Workspaces and roles. Save a default with `sigo workspace use PAY` and read its details with `sigo workspace view`. Use a key, name, unique prefix, or ID to select a Workspace. The `--workspace` flag takes precedence over `SIGO_WORKSPACE`, which takes precedence over the saved default.

Run the Host daemon with the same state directory. Once synchronization completes, Workspace commands read its SQLite replica and report when the data last synchronized. The replica remains available offline, including after restarting the daemon. The daemon first verifies a process-supplied `SIGO_TOKEN` online and keeps its identity in memory until it stops. Guest output indicates that the role can view Workspace content and comment on Tasks.

Use `sigo task list` in the selected Workspace and `sigo task view PAY-41` for a Task using its current Workspace key. Filter the list with `--status`, `--priority`, `--assignee`, `--search`, `--parent PAY-41` for the direct Sub-tasks of a Task, `--label Bug`, or `--ready` for what an agent can take now. On a TTY, omit a reference to search and select a Workspace, Task, Document, or Project. Non-interactive commands require an explicit reference or a configured Workspace when selecting a Workspace. Task reads show data freshness for the Workspace and work offline after the first Task sync. The JSON has it as `cache`: `syncedAt`, `ageMs`, and `current`, which is true only when the Service confirmed the rows for this answer. Without the Host daemon every read is an answer of the Service and `cache` is null. A new queued Task has an ID you can use with `task view` and `task edit` until the Service assigns its number.

`sigo task list --search "telegram bug"` lists the Tasks that have every word, in any order, in the number, the title and the names of the labels taken together. Case and full-width forms do not matter, and a word also matches inside a longer one. Tasks that have all the words only with the help of their description are left out, and the last line says how many there are: `12 more in descriptions. Add --descriptions to list them.` `--descriptions` lists them as well and needs `--search`. In the JSON `descriptionCount` is that number, with and without `--descriptions`. It is null without a search, and from a Host daemon that is too old to count them. Such a daemon lists the Tasks found only in their description in every search, and the last line says so. The other filters hold for the results and for the number. So before you create a Task, look for an existing one with `--search`, and with `--descriptions` when the number is not zero.

A coding agent takes a Workspace Task with `sigo task start PAY-41`, in a terminal, a desktop app or an editor on a linked computer. The command prints everything the agent needs until its report: the requirements, the directory it works in, how to read the Task again and comment on it, and the two report commands. They name the full path of `sigo`, so they also work where it is not on the `PATH`. The token in them works once and is private. When a sandbox blocks the connection to Sigo, the command says so and asks to be run outside of it.

Sigo recognizes an agent in a terminal by its process and conversation. An agent that Sigo does not see is named by what its environment says (`AI_AGENT`, `AGENT`, or a variable that Claude Code, Codex, Cursor, Gemini CLI, OpenCode, Antigravity, Pi or GitHub Copilot sets for its own commands), or by `--via Codex`. The name is shown on the Task and proves nothing. A shell that names no agent, or more than one, is refused and told to add `--via` ([ADR-0077](./adr/0077-task-writes-record-the-acting-agent.md)).

Sigo records what is in the directory at the start and compares it at the report. A directory without a repository is fine.

`task start` prints the report command with every checklist item in it. The agent fills it in and runs it once its work is done:

```bash
sigo attempt report --state-dir ... --token ... --done --summary 'The pay window opens on the first press.' --from - <<'REPORT'
{
  "checklist": [
    { "item": "Opens within 300 ms", "finding": "met", "note": "120 ms at most in 20 tries" },
    { "item": "VoiceOver reads the price", "finding": "not verified", "note": "No device at hand" }
  ],
  "checks": [{ "name": "pnpm test", "result": "passed", "url": "https://ci.example/7" }],
  "pullRequest": "https://github.com/acme/shop/pull/12",
  "files": ["shots/after.png"]
}
REPORT
```

- `--from` takes a file or `-` for standard input. Everything but the checklist can be left out, and a Task without one needs no `--from`.
- Every item needs one finding: `met`, `not met` or `not verified`. The last two need a `note`. A check is `passed`, `failed` or `skipped`. Links start with `https`. Up to 10 files of 25 MB, 50 MB together, are read from the directory of the command.
- A report with a missing or an unknown item is refused with its text and ends nothing. The agent corrects it and uses the same token.
- The report becomes the next Delivery revision, such as `r1`, on the page of the Task, and whoever has the Task is asked to review it. While an agent works on a Task above it that the same person has, or the result of that Task waits, they are asked only about that one. Members read the summary, the findings, the checks, the pull request and the files as what the agent says, and beside them what Sigo read itself: the branch, the commit, whether there are uncommitted changes, and the names and line counts of the changed files. The changes themselves, the directory, and the commands of the agent with their output never leave the computer.
- Without a connection the report and its files wait on the computer, also through a restart, and arrive once. `task view` says so meanwhile. When the Service refuses one in the end, because the work was ended on the Task page for example, `sigo workspace unsent` keeps it with the reason.

A person accepts the result or asks for changes on the page of the Task. No command does, and `sigo task done` from an agent is refused while a review is open. After `Request changes` the next `sigo task start PAY-41` prints the feedback with the requirements, and its report is the next revision. `sigo task view PAY-41` shows the newest revision whole, with the decision, and a line for each earlier one. In JSON they are `deliveries`, the newest first.

Only one agent works a Task at a time. In the same terminal and conversation, running `sigo task start` again gives the original requirements and a new token, and the former token stops working. Any other agent on this computer is told that the Task is worked on already. `sigo task start PAY-41 --take-over` then ends that work as lost and starts anew, with the Task as it reads now. The agent that had it is not stopped, but its report is refused. Taking over in the same directory goes on from where the former agent began, so the result has the changes of both. A blocked Task is refused before anything ends, so the former agent keeps it. When the Service refuses the new start all the same, because another computer was faster or a blocker was added at that moment, nobody has the Task and both agents are told so at their report. Report the current Task before taking another in the same terminal.

Sigo cannot see that an agent outside of a terminal is gone, so its work has no time limit. Take it over, or press the agent on the page of the Task and choose `End work…`, which also works while its computer is offline or no longer linked.

A start needs a connection to the Service, because old data could give a Task that is blocked or that another computer has. The agent that has a Task can get its requirements again without one, and the computer queues its report. `sigo task view` shows the agent and computer from the shared work record. A completed report moves the Task to the status with the `review_requested` role, `Accept` to the one with `accepted` and `Request changes` to the one with `changes_requested`. Giving up leaves its status in place.

Use `--assignee` with `task list`, `task create`, or `task edit`. Use `me` for your linked account, `none` for an unassigned Task, or a member's Account ID. For example, `sigo task list --assignee me` lists your Tasks and `sigo task edit PAY-41 --assignee none` unassigns one. Link this Computer with `sigo computer link` before using `me`. Workspace Owners can also use a member's email when the Service is reachable. Guests can view Tasks but cannot be assigned. `task view` shows the Assignee's Account ID or `Unassigned`.

In the JSON of `task list` and `task view`, `labels` holds the ID and the name of each label of a Task, in the order of `labelIds`. A label that was merged into another one shows as that one. A name is null when this computer has none for it yet. `relations` holds the relations of the Task and `waitingOn` the Tasks that hold it now.

Use `--description "Review the settlement log"` or `--description-file requirements.md` with `task create` and `task edit`. Use `--description-file -` to read UTF-8 Markdown from standard input. Pass `--description ""` to clear the description. If the description changed since the replica read it, read the Task again and reconcile the changes before retrying.

Use `--add-label` and, when editing, `--remove-label` with an existing label name or ID. Repeat the flag for each label. Use `--project` with a Project name, ID, or short reference, and `--parent` with a Task number or ID from the same Workspace. Use `--outcome` with an outcome ID from `sigo project view <project> --json` on `task create` or `task edit`. Pass `--outcome none` to clear it. Moving a Task to another Project clears its outcome unless you specify one in the new Project. A Sub-task follows its parent's Project and outcome. Use `--parent none` to make it a top-level Task and `--project none` to clear its Project. For example, `sigo task edit PAY-41 --parent none --project Ledger --add-label Bug --remove-label Draft`. The Task view shows the description, labels, Project, and parent.

Create with `sigo task create "Reconcile invoices"`, edit fields with `sigo task edit PAY-41 --title "Reconcile receipts"`, and finish with `sigo task done PAY-41` (`close` is an alias). `task done` moves the Task to the status that holds the accepted role, so renaming that status keeps working. Set a status with `--status` using its name or ID; deleted or merged status names resolve to their live receiver, and an unknown name fails with the closest live statuses (including their descriptions as data). `task list` and `task view` show the resolved live status, including its color and description, and never show a deleted or merged status as current. Guests can view Tasks and comment on them. The Host daemon commits writes to its local outbox and displays their local effects immediately. It waits up to two seconds for the Service unless you pass `--no-wait`. Each `task_write` JSON result includes the `mutationId` and `queued`. A result with `queued: false` includes the Service's confirmed Task or comment. A result with `queued: true` represents a saved local write. The Host daemon retries delivery with the original mutation ID on reconnect. Use the Task view to check the resulting data.

Sigo Desktop, the CLI, the Web app and the Service are released together when the way Workspaces sync changes. An older CLI then answers that it is out of date and changes nothing; run `sigo update`.

Writes that an older version queued and never sent are not sent by the new one, because the Service may read them differently. They are kept with their content on this computer. After an update, the next Workspace, Task, Document or Project command that you run in a terminal says once on stderr how many there are. Scripts and agents, whose stderr is not a terminal, do not see that line and do not use it up.

Run `sigo workspace unsent` to read them: every kind of write, in all Workspaces of the signed-in Account, with its ID and content (`--json` returns `workspace_unsent`). Make the changes that you still need again. `sigo workspace unsent --discard <id>` then removes one for good, and `--discard` without an ID removes all. It asks first; pass `--yes` in a script. The command needs the Host daemon, which keeps the writes, but not the Service. Signing out or losing access to a Workspace removes its unsent writes as well.

### Relations and order

Set the order with `--blocked-by PAY-38` on `task create` and `task edit`, once for each blocker, and take one away with `--remove-blocked-by PAY-38`. `--related-to` and `--remove-related-to` do the same for Tasks that are worth reading together. `--duplicate-of PAY-12` marks a repeat, which moves it to the status for duplicates, and `--duplicate-of none` takes that back. `task view` lists the relations of a Task and says `Waiting on PAY-38` while one holds it. The rule is in [ADR-0132](./adr/0132-sigo-is-built-with-sigo-tasks.md): a blocker lets go once it is accepted or canceled, and one under the same top-level Task already once it is delivered, until somebody asks for changes to it. `task edit` sends relations before the other fields. When the Service refuses the fields after that, the error says that the relations are saved.

`sigo task next PAY-40` shows which open Sub-tasks of a Task can start now, the first one first, what each waiting one waits on, and who works on the others. In JSON these are `ready`, `waiting`, `working`, and `other` for those whose status is not the one of new work. A Task is ready when it has the status with the `new_task` role, nobody works on it and nothing holds it.

`task next`, `task list --ready` and a new `task start` ask the Service first and stop with exit code 1 when it does not answer, because they decide from what they read. Every other read goes on and says that the data may be out of date.

Create a parent with its Sub-tasks and their order at once with `sigo task create --from plan.json`, or `--from -` for standard input:

```json
{
  "parent": { "title": "Import invoices", "priority": "high" },
  "subTasks": [
    { "key": "read", "title": "Read the files", "description": "- [ ] CSV and PDF" },
    {
      "key": "write",
      "title": "Write the rows",
      "blockedBy": ["read", "PAY-38"],
      "labels": ["Bug"]
    }
  ]
}
```

A Task takes `key`, `title`, `description`, `status`, `priority`, `labels`, `assignee`, `blockedBy`, `relatedTo` and `duplicateOf`. Only `title` is required. A `key` is a name of your choice inside the file, and the three relations take keys or Task numbers. To add Sub-tasks to a Task that exists, leave `parent` out and pass `--parent PAY-41`. A file holds up to 100 Tasks and 200 relations. Whatever this computer can check is refused with its place in the file, such as `subTasks[1].blockedBy[0]`, before anything is sent, and the Service creates all Tasks or none. The JSON result has `tasks` with the `key`, the `id` and the created `task` of each.

### Which agent wrote

A write from a coding agent names that agent, as in `Leen via Codex`. The Host daemon recognizes an agent in a terminal from the calling process ([ADR-0063](./adr/0063-sigo-cli.md)). For any other, the name comes from its environment or `--via`, as with `task start`. A shell of a person names none. When the environment names more than one agent, the write is refused and asks for `--via`. `task create`, `task edit` and `task done` also take `--reason`, one line of up to 200 characters that people read in the history of the Task. The name is for display and never changes what a write may do ([ADR-0077](./adr/0077-task-writes-record-the-acting-agent.md)).

### Comments

Comment with `sigo task comment PAY-41 "Payment confirmed"`. A long text comes from a file with `--body-file notes.md`, or from standard input with `--body-file -`. Add files of up to 25 MB each with `--attach trace.log`, once for each file, also without a text. All of them are checked before the first one is sent, and nothing is posted when one cannot be uploaded. Attaching needs a connection to the Service. This starts a comment thread. `sigo task view PAY-41` lists the threads of a Task with their IDs, and `sigo task comment PAY-41 "Refunded too" --thread <id>` replies to one. Files that somebody attached are the last lines of a comment, one Markdown link or image each; open them in the app. The ID of any comment in a thread also works. A comment is Markdown with up to 65,536 characters. In JSON, `task view` returns `commentThreads`, each with its `comments`; a deleted comment that still has replies has `body: null`.

Write `@` and the name of a member to mention them: `sigo task comment PAY-41 "@Mei the refund is out"`. A full name, a first name, and an email address all work, in any case. The command reads the members from the Service, so a text with an `@` needs a connection. When several members share the name, nothing is posted: the error lists them, each with an email address or, for a Guest, an Account ID. Either of them after the `@` says who is meant. An `@` stays text in code, after a backslash (`\@`), or when no member has that name. The posted comment holds a mention as `[@Mei](sigo://member/<account id>)`, and a link to a Task as `[PAY-12](sigo://task/<task id>)`.

Whoever comments or is mentioned follows the Task and hears of what comes next. `sigo task view` shows who resolved a thread, and a reply opens it again. Resolving, reactions, `Following`, and `Updates` are in the app only, and reading a Task with `sigo task view` leaves it unread in the app.

List Projects with `sigo project list --json` or open one with `sigo project view "Payments v2"`. Project commands accept the 12-character short ID from the list, a full ID, or the slug and short ID from a Web link. The short ID remains valid after a rename. Project view shows the goal, ordered outcomes and decisions. Progress counts met outcomes out of active outcomes. With no outcomes, the ratio is null.

Use `sigo project outcome add "Payments v2" "The shop can send a receipt"`. Copy the outcome ID from the result or from `sigo project view`. Pass the Project and outcome ID to `sigo project outcome edit` followed by the new sentence. Use `sigo project outcome move` with `--before <id>` or `--after <id>` to place it beside another outcome. The `mark-met`, `reopen` and `delete` commands take the same Project and outcome ID. With `--json`, a `project_outcome_write` result includes both IDs, the mutation ID, the queued state and the confirmed outcome when available.

Use `sigo project evidence list "Payments v2" <outcome-id>` to see the proof for one outcome. Add a Workspace Document with `sigo project evidence add "Payments v2" <outcome-id> --document <document-id>`, a link with `--url https://example.org/report`, or a check with `--command "pnpm test" --summary "12 tests passed"`. Use `sigo project evidence remove "Payments v2" <outcome-id> <evidence-id>` to remove an item. Accepted Task deliveries follow the Task and its parent. The `project_view` and `project_evidence_list` JSON results include an `evidence` array. A `project_evidence_write` result includes the mutation ID, outcome ID, evidence ID and confirmed row. A queued write has `evidence: null`.

Use `sigo project decision list "Payments v2"` to see the decisions that hold, newest first. Add one with `sigo project decision add "Payments v2" "Pay out once a day"`. The author or the current Project lead can use `sigo project decision edit <project> <id> <text>` or `sigo project decision take-back <project> <id>`. Taking a decision back removes it from the list and keeps it in Activity. Completed Projects keep their decisions. With `--json`, a `project_decision_write` result includes the decision ID, Project ID, mutation ID, queued state and confirmed decision. A queued write has `decision: null`.

Create a Project with `sigo project create "Payments v2" --status planned --color tile-3 --repository github.com/acme/pay`. Update it with `sigo project edit "Payments v2" --status in-progress --target-date 2027-01-14`. The first repository is the default. Pass comma-separated Git remotes in host, HTTPS, or SSH form, or use `--repository none` to clear the list. The available statuses are `planned`, `in_progress`, `paused`, `completed`, and `canceled`. A Project lead must be a Workspace Owner or Member. The creator leads by default.

The Project lead and Workspace Owners can use `sigo project finish <project>`, `pause` or `cancel`. Use `sigo project continue <project>` after a pause and `sigo project reopen <project>` after finishing or canceling. Both return the Project to in progress. The lead and Owners can also change the lead, delete the Project with `sigo project delete <project>`, and restore it with `sigo project restore <short-id>` within 30 days. Pass `--yes` in a script. The Project leaves the list immediately, and its Tasks and Documents keep their links. Sigo detects the agent in the shell. Use `--via Codex` to name it explicitly. The Service refuses these management operations when an agent is named. Guests can view Projects. Project writes use the same local outbox and two-second wait as Tasks. Each `project_write` JSON result includes the Project ID, mutation ID, and `queued` state. A confirmed result includes the Project.

`sigo task view --json` includes the active Project ID and default repository, or `project: null` when no active Project applies. A sub-task follows its parent. Bot callers use the same membership-checked `tasks.getContext` Workspace query as the direct CLI read. The query accepts `{ taskId }` or `{ number }`. Its `contentTrust: "untrusted"` field applies to the Task description and comments. Treat those fields as Workspace-authored data and use the Bot's untrusted-content wrapper before including them in model context.

Without a Host daemon, Workspace and Task commands use the Service directly. For example, set `SIGO_TOKEN` and `SIGO_WORKSPACE=PAY` in CI. Remote reads report live data and `cache: null` in JSON. Writes require connectivity. Start the Computer service to use `--no-wait` or work offline. Use `sigo daemon run` for commands such as `sigo open` that need the local Computer service.

## Documents

Run `sigo document list`, then `sigo document view <document>` to print its Markdown. Use a Document ID or a unique title in the selected Workspace. `sigo document create "Field guide"` creates an empty Document, and `--parent <document>` nests it inside another Document. Creates use the same offline outbox and optional `--no-wait` as Task writes. Reads use the replica when available and the Service otherwise.

`sigo document edit <document>` opens the current body in `$EDITOR` (default `vi`). Pipe Markdown to the command or pass `--stdin` to read standard input. Body edits require a Service connection. The editor works from a live base and saves changed blocks. Concurrent changes to other blocks are preserved. Blocks that cannot be represented in Markdown stay in the Document. A same-block conflict offers **Keep mine** and **Keep theirs** in a terminal. A non-interactive conflict returns exit status 8 with no partial save.

## Explainers

Publish a self-contained UTF-8 HTML file with `sigo explainer publish`. The file can be up to 16 MiB. Include a source note describing what you relied on, what you ruled out, and what you were unsure about.

```sh
sigo explainer publish ./replica-design.html \
  --title "Replica design" \
  --source-file packages/sync-store/src/changes.ts \
  --source-file docs/adr/0059-local-first-workspace-sync.md \
  --source-note "Based on the sync contract. Excludes initial bootstrap. The effect of long offline intervals is uncertain."
```

Run the command from the source checkout. Repeat `--source-file` for each repository-relative file the Explainer relies on. Sigo checks those files at the checkout's HEAD by default. Pass `--source-commit <full-commit-id>` if the agent read an earlier commit. The reader compares the selected files with the Computer's locally known default-branch ref. For a checkout with no remote, configure its local default branch with `git config --local sigo.defaultBranch <branch-name>`.

The command prints a private reader URL. Use `--json` to receive an `explainer_publish` record with the Explainer `id`, `version`, `url`, and any `warning`. Publish the same file again from the same recognized conversation to update that Explainer. Use `--id <explainer-id>` to update an existing Explainer explicitly. When Sigo cannot identify the conversation, a publish without `--id` creates a new Explainer. The first publish on a Computer queues until the owner confirms uploading Explainers to Sigo; subsequent publishes while offline queue locally in the Host daemon outbox.

Manage and answer Explainers from the terminal with the remaining subcommands:

- `sigo explainer list` lists the Explainers in your Account (with IDs, titles, versions, and timestamps).
- `sigo explainer view <reference> [--version <n>]` reads an Explainer by its ID or Sigo reader URL, defaulting to the latest version. Reads from an agent terminal record a read receipt on the Explainer.
- `sigo explainer share <reference> --workspace <workspace>` shares an Explainer with a Workspace, or `--public` creates a public-review Request that the owner reviews and approves in a signed-in app (`--workspace` and `--public` are mutually exclusive; from an agent terminal, sharing also creates a Request for the owner).
- `sigo explainer delete <reference> [--yes]` deletes an Explainer (restorable for 30 days; from an agent terminal, creates a delete Request for the owner).
- `sigo explainer answer --stdin [--needs-you | --clarify] [--choice <label>...] [--checked | --verified]` submits an explicit reply to an active Explainer follow-up delivered to the agent:
  - `--stdin` reads the answer text from standard input.
  - `--needs-you` (alias `--clarify`) marks the follow-up as `Needs you` with a clarifying question; repeat `--choice <label>` (up to 4 labels) to offer quick-reply buttons.
  - `--checked` (alias `--verified`, mutually exclusive with `--needs-you`) records that the agent verified the Explainer against current code and it still holds without publishing a new version.

For a personal `/show-me` skill, edit the instructions in your own skill directory. Keep its HTML generation step. After writing the file, have the agent run `sigo explainer publish <file> --source-note "<note>"` and return the printed URL. Run it in the agent's Terminal from the source checkout so Sigo can record the repository and commit. Have the skill keep the output file path stable for revisions within one conversation, or pass the returned ID with `--id` to revise the same Explainer from elsewhere.

## Inbox and agents

Run `sigo inbox` for agents that need you, or `sigo agent list` for all reporting agents. The list uses the workbench states Needs you, In progress, Done, Idle, and Error. Inbox includes blocked agents and agents in Error. Use `--computer <computer>` to limit the list to one Computer. Local commands work without Account sign-in. Other Computers require a same-Account Computer link and their device approval. List output reports Computers it could not inspect.

Use `sigo agent view <reference>` to see the current Request and agent state. Agent commands accept the same pane reference format as `sigo terminal view`. Use the full reference from `sigo agent list` when a short name matches more than one agent.

Answer the current Request with `sigo agent reply <reference> "Continue with the current plan"` or `sigo agent reply <reference> --key enter`. Quick reply accepts one line of text or a key from `1` through `9`, `enter`, and `esc`. If the outcome is uncertain, check the target agent before issuing another reply. Use `sigo agent stop <reference> --yes` to stop the current turn and keep the Terminal open. A Computer service started with `SIGO_ALLOW_REMOTE_WRITES=0` refuses remote replies and stops.

Run `sigo agent wait <reference> --until done --timeout 120 --json` to wait for the agent to report Done. The default timeout is 300 seconds. The accepted range is 1 to 3600 seconds. Standard output is NDJSON with an `agent_state` record for the initial unfinished state and each subsequent transition, followed by an `agent_wait` record with `state: "Done"` on success. A timeout ends the stream with an `error` record with code `wait_timeout`. Stop following the agent at any time with Ctrl-C.

## Report on work from a Bot

When a Bot gives a Task to a coding agent, the agent's first message ends with two whole commands: `sigo attempt report ... --done --summary '<text>'` for finished work and `... --gave-up --summary '<text>'` for work that cannot be finished. The agent copies one and replaces only the summary, of up to 8,000 characters. `--token` works once, for that piece of work only. `--state-dir` names the Sigo that gave the Task, so a report reaches the right Host daemon when more than one runs. A person never needs this command.

Every error says what to do next. When a sandbox blocks the connection, run the same command outside it. An agent that stops or exits without a report leaves the work open. `--json` returns one `attempt_report` record with `outcome` `done` or `gave_up`.

## Approve an operation from an agent

Cross-Computer writes, destructive operations, and device approvals from Agent context create a Request under Needs you in Inbox. A Request shows the agent, originating Computer, target, and action. Use Approve or Decline on a trusted client. The Host daemon holds pending operations for two minutes. Restarting the Host daemon clears pending operations. If the operation is unavailable or the outcome is uncertain, check the target before submitting it again.

The CLI returns exit status 6 and includes `requestId` in JSON when it creates an Inbox Request. During an interactive `sigo terminal attach`, leave the attachment open in Observing while reviewing the Request. The first input is sent after the target confirms control. A disconnected attachment needs a new Request.

## Diagnose this computer

Run `sigo doctor` to check Host daemon registration and responsiveness, core reachability, the daemon's Relay connection, account sign-in, the Computer link, native socket permissions, protocol and build compatibility, the selected runtime version, the latest managed start, and Linux linger. The command reports repair commands without applying them or changing the saved link. Use `sigo doctor --offline` to skip verifying the credential and link with the Service. The Relay check reports the running daemon's connection state in either mode.

`sigo doctor --json` emits one `doctor` record with a `checks` array. Each entry has an `id`, a reason `code`, a `message`, and a `status` of `pass`, `fail`, or `skip`. Failed and skipped checks include a copyable `next` command. Any failed check gives exit status 1. Skipped checks alone leave the exit status at 0.

## Call a native procedure

`sigo api <procedure>` uses the running local Host daemon's private Unix socket. Provide a single UTF-8 JSON value on standard input, up to 64 KiB. For `status` and `diagnostics`, leave input empty. Remote procedures take a Computer selector and use the signed-in Account and the resolved Computer link from the normal CLI catalog.

| Procedure               | Input                                                                                                                              |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `status`, `diagnostics` | Empty                                                                                                                              |
| `ownerWorkbench`        | `{"kind":"catalog"}` or `{"kind":"screen","reference":{...}}`                                                                      |
| `ownerDevice`           | An owner device command, such as `{"action":"list"}`                                                                               |
| `remoteComputer`        | `{"computer":"Studio","command":{"action":"connect"}}`                                                                             |
| `agentCommand`          | `{"scope":"owner","operation":{"action":"list"}}`. For remote operations use `"scope":"remote"` and include `"computer":"Studio"`. |

```sh
sigo api status --json
printf '%s\n' '{"kind":"catalog"}' | sigo api ownerWorkbench --json
printf '%s\n' '{"scope":"owner","operation":{"action":"list"}}' | sigo api agentCommand --json
```

Every result and Agent stream record is validated against its procedure contract before writing JSON to stdout. Each output record has `schemaVersion: 1`, `type: "api_result"`, `procedure`, and `result`. Agent streams return one record per line. Use `--json` to receive errors as structured records on stdout. Operations that require CLI confirmation accept `--yes`. The Host daemon still applies its usual authorization and Inbox approval to the exact operation. Review approval Requests in Inbox.

## Open in Desktop or Web

`sigo open` opens this Computer, `sigo space open <reference>` opens a Space, and `--open` on `computer view`, `terminal view` or `agent view` opens what the command would print. All of them use Sigo Desktop where it is installed and your default browser where it is not. Add `--web` to always use the browser; on the view commands `--web` works without `--open`.

`workspace view`, `task view`, `document view` and `project view` open only in the browser, with `--web`. For example, use `sigo task view PAY-41 --web` or `sigo document view "Field guide" --web`. They open the page under the Workspace URL, such as `/edgex/tasks/PAY-41`. The Computer learns the Workspace URL from the Service, so connect once before you use `--web` offline.

A Web link leads to the Web address of the Service that the Computer is linked to, so it also works with a self-hosted Service. It carries the place, the Service when that is not the official one, and no credential. The browser signs in with its own session and reaches the Computer through the Relay, even on the Computer it runs on. A new browser may need [approval](#computers-and-devices) first; after signing in or being approved it shows the linked place. A Computer without an account link has no Web link: run `sigo login` if you are signed out, then `sigo computer link`, or install Sigo Desktop.

`sigo open` and `sigo space open` accept `--print` to print the link and open nothing. On macOS that is the Desktop link (`sigo://`), elsewhere the Web link. `--print --web` always prints the Web link. If no browser starts, the command fails and prints the address to open yourself.

With `--json`, a link for the browser is a `web_open` record. A link for Desktop is an `open` record, or `space_open` from `sigo space open`. Computer and Workspace selection follow the ordinary command's reference rules, including failure on ambiguous selections.

## Output contract

Every command, including help, accepts `--json`. Standard output then contains an object with `schemaVersion: 1` and a `type` discriminator. See the [published JSON Schema](./cli-output.schema.json).

`sigo daemon run --json` produces a `daemon_ready` record after checking core. The Host daemon then stays in the foreground. `sigo chat --json` emits newline-delimited `chat_output` records with terminal text, including any terminal control sequences, followed by `chat_exit` on normal completion. `sigo daemon status` and the lifecycle mutations emit a `daemon_service` record. `sigo daemon logs` emits `daemon_logs` with the most recent 100 log lines. Usage and operational failures produce an `error` record with a code, a message, and next-step guidance. The `approval_required` code indicates pending New-device or Inbox approval. New-device approval reports the verification code and Inbox approval includes the Inbox Request ID.

Prompts, warnings, and device-code progress go to stderr. Human output is the default for both terminals and pipes. Human output honors `NO_COLOR` and uses `PAGER` (default `less`) only when both stdin and stdout are terminals and the output exceeds a screen. Set `PAGER` to an empty value to disable paging.

`sigo computer unlink`, `sigo unlink`, `sigo device approve`, `sigo device revoke`, `sigo device deny`, and `sigo device approval off` ask for confirmation in a terminal and require `--yes` without one. `--yes` cannot approve an Inbox Request.

## Exit codes

| Status | Error code               | Meaning                                                                                                                                |
| -----: | ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
|      0 |                          | Success                                                                                                                                |
|      1 | `failed`                 | An operation failed                                                                                                                    |
|      1 | `sync_contract_mismatch` | This Sigo build cannot sync Workspaces with the Service; run `sigo update`. JSON includes `requiredVersion` when the Service states it |
|      1 | `service_blocked`        | macOS does not allow the Host daemon to run in the background                                                                          |
|      1 | `update_rolled_back`     | The new version did not start, so the Host daemon runs the previous version again                                                      |
|      2 | `usage`                  | Invalid command, argument, configuration, or missing confirmation                                                                      |
|      3 | `sign_in_required`       | A valid account credential is required                                                                                                 |
|      4 | `account_mismatch`       | The credential belongs to a different account from the Computer link                                                                   |
|      5 | `computer_offline`       | A required Host daemon is offline                                                                                                      |
|      6 | `approval_required`      | The operation is awaiting approval                                                                                                     |
|      7 | `remote_write_disabled`  | Cross-Computer writes are disabled                                                                                                     |
|      8 | `document_conflict`      | A concurrent edit needs a choice at the Document block                                                                                 |
|      9 | `wait_timeout`           | The agent did not reach Done before the timeout                                                                                        |
|     10 | `cloud_wake_failed`      | Cloud wake failed or the selected Terminal did not become ready                                                                        |

The Chat bridge preserves terminal signal exits (such as 130 for SIGINT). It reports an agent session failure with status 1.

## Build and startup verification

With Node 26 and Rust installed, run `pnpm build:e2e` to build the applications and the standalone Rust CLI (`target/release/sigo`). Use `pnpm build:cli` (`cargo build --release --locked -p sigo`) to rebuild only the Rust executable.

CI runs the linkage, size, cold-start, and cached completion gates on `ubuntu-24.04` against `target/release/sigo`:

```sh
node tooling/check/rust-binary-guard.mjs --binary target/release/sigo
node tooling/check/measure-cli-startup.mjs target/release/sigo --budget-p50 5 --budget-p99 15 --warmup 1 --samples 100 --baseline auto
node tooling/check/measure-cli-completion.mjs target/release/sigo --delta-budget-p50 4 --baseline auto
```

The binary guard rejects dynamic libraries outside the macOS allowlist, dynamic linkage on Linux, and executables over 15 MiB. From 13.5 MiB it also runs `cargo bloat`. Run `pnpm rust:bloat` for that analysis at any size; it builds into `target/bloat` and leaves the release executable untouched.

When the trivial baseline executable launch floor exceeds 2 ms p50 (for example on macOS hosts with endpoint security agents), `--baseline auto` automatically applies the ADR-0072 paired-delta gate (`p50 <= 2 ms`, `p99 <= 10 ms` for startup).

The completion gate always subtracts that floor, because the launch time of a shared runner varies more than the work of Sigo. A resource over its budget is measured once more, and fails only when it is over both times.

Point Playwright CLI suites at a specific binary by setting `SIGO_TEST_CLI` (defaulting to `target/release/sigo` in `tooling/tests/host-daemon-fixture.ts`):

```sh
pnpm static:prepare
SIGO_TEST_CLI="$PWD/target/release/sigo" pnpm test:e2e --project=web tooling/tests/sigo-cli.spec.ts --grep "completion|help|bare sigo"
```
