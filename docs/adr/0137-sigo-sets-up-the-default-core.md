---
status: accepted
---

# Sigo Sets Up the Default Core by Itself

Date: 2027-01-02. Accepted by the owner, under the brief "whoever downloads Sigo can use it at once, without installing `herdr-core` and without knowing what Herdr is; best possible user experience, no regard for history, no technical debt, no over-design, large changes are fine". Amends the order of core selection in [ADR-0006](./0006-desktop-hosted-companion.md). Not implemented yet.

Sigo needs a running `herdr-core` and only looks for its socket. Without one, Desktop says `Start herdr-core on this computer` and offers `Look again`. It says the same when the core is installed but stopped, for example after a restart. Somebody who does not know Herdr is stuck there (P1).

Sigo is one client of `herdr-core` among others. The core, its Spaces and its terminals are shared with Herdr App and `hc`, and stay so.

## Decision

### One core by default (P2, P3)

- **Sigo uses the core of the `default` session**, as Herdr App does, so both show the same Spaces and terminals. The order is: explicit `HC_SOCKET`, the core that the person chose, the default core.
- **Scanning no longer decides.** It only lists what can be chosen in Settings. A saved choice stays valid.
- **Sigo sets up the default core only.** To a chosen core it only connects. When that fails, it gives the reason with `Try again` and `Use default`. It never changes to the default core by itself, because the terminals would seem to be gone.

### The Host daemon sets it up (P1, P2)

The Host daemon owns this on macOS and Linux. Clients show its state and decide nothing.

| The default core                                        | What Sigo does                                                                              |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Not installed                                           | Installs the pinned version with the official installer, without asking, then starts it     |
| Installed, not running                                  | Starts it when the Host daemon starts, when Desktop opens, and when a terminal is created   |
| Gone while Sigo was connected to it                     | After the usual time to reconnect, shows `Terminals are stopped` with `Start`               |
| Older than the minimum                                  | Runs `hc update`, which keeps the terminals running                                         |
| Older than the minimum, kept by a package manager       | Shows the command that the core names                                                       |
| Newer than the pinned version, same protocol generation | Connects                                                                                    |
| Newer protocol generation                               | Asks for an update of Sigo                                                                  |
| Installation fails, or there is no network              | Shows the reason, `Try again` and the command to copy; tries again when the network is back |

- **Installing says what it does.** While it runs, the page says `Setting up terminals…` and, in small type, that it installs `herdr-core` in `~/.local/bin`.
- **The pinned version is the one in `herdr.lock.toml`**, which Sigo is tested with. The minimum version and the supported protocol generation stand beside it. Sigo never downgrades a core and never updates one that is new enough.
- **A core that went away is not started again at once.** Sigo cannot tell `hc server stop` from a crash for certain, and must not work against the person. The three moments in the table and `Start` bring it back.
- **The core must outlive the Host daemon.** An update, a restart or `Turn off on this computer` ends no terminal. The core detaches itself through launchd or systemd; Sigo relies on that and tests it.
- **`Remove Sigo` leaves the core and its terminals**, because Herdr may use them.

### Only the installed Environment does this (P4)

A daemon with a development or test state directory ([ADR-0100](./0100-one-installed-environment-per-computer.md)), or with `HC_SOCKET`, never installs, starts or updates a core. Trying a build cannot change the daily one.

### Herdr may be named

UI copy says `Terminals` first and names `herdr-core` where it helps, such as the line about the installation. No step needs to know what it is. The first page after the setup stays `New Space`: only the person knows the folder, and Sigo does not write a Space into a layout that it shares.

## Considered options

- **A core of its own for Sigo**, in a separate session. One owner and no clash of versions, but terminals and Spaces of Herdr would be missing in Sigo and the other way round. Rejected by the owner.
- **The core inside the Sigo release.** Works offline and needs no installer, but brings a second copy of a shared program whose updates belong to `hc update`. Rejected by the owner.
- **A button `Install it for me`**, as Herdr App has after an installation from its DMG. Rejected: it asks for a decision with one sensible answer, from people who cannot judge it (P1).
- **The latest version for a new installation.** Rejected: the first launch would run a combination that nobody tested (P5).

## Consequences

- The first launch without a core needs a network. The rest of Sigo works meanwhile.
- The installer script comes from `releases.herdr.dev` at run time. It checks the digest that its manifest names, and on macOS the signature of the core. On Linux the trust is in that server, as for anybody who installs Herdr.
- On macOS, privacy requests from programs in terminals name `Herdr Core`, not Sigo.
- Who keeps several sessions chooses one in Settings. Sigo no longer shows all of them at once.
- The state of the core becomes one closed set of cases in the Environment protocol, which ships with a version bump ([ADR-0090](./0090-versioned-workspace-sync-contract.md) has the same rule for sync).
