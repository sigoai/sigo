---
status: accepted
---

# The sigo Command Comes With the Runtime

Date: 2026-12-29. Accepted by the owner on 2026-12-29, under the brief "ultimate user experience, no regard for history, no technical debt, no over-design, large changes are fine, Rust community and NSH best practice". Amends [ADR-0101](./0101-one-os-managed-daemon-that-follows-desktop.md) (what `sigo update --bootstrap` installs).

A person who installed Desktop got `command not found: sigo` in a terminal. The runtime was there, but the command waited for **Sigo > Install sigo command**, a menu item that nobody looks for, and `~/.local/bin` is not on the `PATH` of a new Mac.

## Decision

- **Every bootstrap installs the command (P1, P3).** `sigo update --bootstrap` installs `~/.local/bin/sigo` once a runtime is selected, also when macOS blocks the service or the person turned it off. The menu item, its dialogs and `--install-command` are deleted. `--bin-dir` still names another directory, and then Sigo changes no `PATH`.
- **The command is a symlink** to `~/.sigo-host/runtime/current/sigo`, so an update of the runtime reaches it. The target also says whose it is. The script of 0.1.35 and older is recognized by its first lines and replaced. Any other `sigo` stays.
- **Sigo puts the directory on `PATH` by itself, as rustup and uv do.** It asks the login shell first and changes nothing when the directory is there. Otherwise it appends one line to `~/.zshenv`, to the first of `~/.bash_profile`, `~/.bash_login` and `~/.profile` that exists, or writes `~/.config/fish/conf.d/sigo.fish`. The line does nothing when the directory is already on `PATH`, so Sigo also writes it when the shell does not answer in five seconds.
- **A command that could not be installed never fails the update.** The last line of `--json` carries the outcome.
- **Desktop looks at the file and stores nothing.** Settings > General has a row only while the command is not there, with what is in the way and `Try again`. That step installs the command alone: a whole bootstrap could restart the service and end a Bot turn.
- **`Remove Sigo` takes back the command and the line,** and leaves the rest of the file as it was, byte for byte.
- **Only an installer does this.** An unsigned build changes the command only in a directory that its caller names.
- **`current_executable()` resolves symlinks.** On macOS `std::env::current_exe` returns the symlink, and an updater must know its own file.

## Considered options

- **`/usr/local/bin` or `/etc/paths.d`.** Rejected: both need an administrator password on a new Mac.
- **`PATH` only in the terminals of Sigo.** Rejected: the command would be missing in every other terminal.
- **A notice that asks the person to change `PATH`.** Rejected: it hands them work that Sigo can do (P1).
- **Install at every launch.** Rejected: a second way to install, for a file that hardly anyone deletes. The next update brings it back, and so does `Try again`.
- **Keep the menu item for repairs.** Rejected: it cannot help with another program or a directory that is read-only, and it says that there is a step to do.

## Consequences

- The first launch of Desktop installs the command. Dragging the app to Applications runs no code.
- A terminal that was open before does not see a changed `PATH`.
- For shells other than zsh, bash and fish, `sigo update --bootstrap` says that the directory has to be added.
- When the runtime store is damaged, the shell reports a missing file instead of the hint that the script printed.
- The standalone installer that is published pins runtime 0.1.17, which knows `--install-command`. The next one must not pass it.
