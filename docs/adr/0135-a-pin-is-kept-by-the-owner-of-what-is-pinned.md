---
status: accepted
---

# A Pin Is Kept by the Owner of What Is Pinned

Date: 2027-01-02. The owner chose the direction and delegated the decisions below to the agent. Not implemented yet. What a person sees is in [Design Decision 0278](../design/decisions/0278-what-a-person-pins-is-on-top-of-the-sidebar.md).

Sigo has three ways to keep something at hand, and none covers Bots and Spaces. An agent is pinned with the label `herdr.pinned` and rises inside `Agents`. A Project is pinned per person in its Workspace. A Favorite is a Palette item kept on one device. A person who wants a Bot, a Space, an agent and a Project in one place cannot have it.

## Decision

- **There is one concept, the Pin, for four kinds: Bot, Space, agent and Project.** Favorites are removed.
- **Whoever owns the thing keeps its pin (P2).** It goes away with the thing, in the same write where the owner has one.

  | Pinned  | Kept by                                                                                                           | Goes away                                          |
  | ------- | ----------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
  | Agent   | `herdr-core`, label `herdr.pinned`, shared with Herdr App, as now                                                 | With its terminal                                  |
  | Space   | Its Environment, in the record that holds the Space icon ([ADR-0134](./0134-the-computer-owns-the-space-icon.md)) | When the Space is gone and can no longer be undone |
  | Bot     | Its Environment, as a field of the Bot                                                                            | With the Bot                                       |
  | Project | Its Workspace, per person, as now                                                                                 | With the Project or the membership                 |

- **`Pinned` is a projection.** Clients read the four sources and keep no copy that can disagree. There is no pin service, no table for all kinds and no list in the account.
- **Only the order belongs to the device.** It spans owners, so none of them can keep it. It is a list of references per account; a reference without a pin is skipped, and a pin without a reference comes last. It never decides whether something is pinned.
- **Desktop reads pinned Projects over the account connection,** when it starts, when its window comes to the front and after a change in an embedded page. It does not poll ([ADR-0093](./0093-event-driven-desktop-and-idle-release-gate.md)). The last answer is kept for the next start and is erased on sign-out.
- **The pins of Spaces and Bots ship with ADR-0134,** in one new Environment protocol version ([ADR-0108](./0108-one-answer-to-compatibility.md)), and with all four kinds at once.
- **Stored Favorites are deleted and not converted.** This is an exception to P4, made knowingly: they are a convenience on one device, and most of their kinds have no pin to become.

## Considered options

- **One ordered list on the device, as Favorites are.** The least code and no protocol change. Rejected: a person would pin again on every device (P1), and the pins of agents and Projects would be kept twice (P2).
- **One list in the account.** It would keep the order too. Rejected for the reason in ADR-0134: a Space is private to its Environment, and the Service would learn about Spaces.
- **One table for all pins in the Environment.** Rejected: agents and Projects are not its to keep, and a deleted Bot would leave its pin behind.
- **Keep Favorites for Documents, Explainers and Commands.** Rejected: two words for one wish. The palette finds these by name and by recent use.
- **A pin that outlives its terminal and resumes the agent.** It needs a session as an entity with its own life. Rejected here (P3); it would be a decision of its own.

## Consequences

- A pin made on one client is there on every other one. Two devices can show the pins in a different order.
- Commands and Documents cannot be kept at hand any more, except through recent use.
- A computer that is offline cannot change the pins of its Spaces, Bots and agents.
