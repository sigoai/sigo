---
status: accepted
---

# Lark Verification Guards a Workspace, Not an Account

Date: 2026-12-30. The owner accepted these rules in an interview, under the brief "best possible user experience, no regard for history, no technical debt, no over-design, large changes are fine, best practice". Not implemented yet.

The first team customer works in Lark and wants its people to enter Sigo with their Lark account. Sigo has no Lark ISV certification, so it cannot publish one app for every company. An Account also holds a person's own Bots and Computers, which an employer must not control.

> Amended 2027-01-02 by [ADR-0136](./0136-the-path-names-the-page.md) (accepted, not built): every Workspace has an address from its creation, the UI calls it `Workspace URL`, connecting Lark no longer makes one, and Lark sign-in asks for it instead of the Workspace name.

## Decision

### A Workspace may require proof of a Lark company (P2)

- **The Owner connects the company's own Lark app** by App ID and App Secret. No organization or team is added: the company is a property of the Workspace, its `tenant_key`.
- **Verification belongs to a person and a Workspace,** not to a session or a device. Web, Desktop, Mobile, the CLI and the Host daemon's replica all follow it without a prompt of their own.
- **Members must pass.** The Owner is never locked out, or nobody could repair the setup. Guests are exempt and join by invitation only.
- **`Company members join automatically` is offered when the Owner connects the app, and is on by default there.** An Owner who connects the company expects its people to get in. The switch stands beside the button and says that no approval is needed, that current Members have 7 days to verify, and that each Member is billed on a paid plan. Leaving it on turns on verification and automatic joining together. When it is off, a colleague without an invitation sends an Access request. Changed on 2027-01-01 by the owner: it was off by default because of billing, and the first colleague to sign in met an Access request. Workspaces that are already connected keep their setting.
- Several Workspaces may use the same app, each with its own settings.

### Lark is also a way to sign in to an Account (P1)

- **A Lark identity is the region, the App ID and the `open_id`.** Sigo never links or creates by email: anyone can create a Lark company and give a member any address.
- **An unknown identity asks before it creates anything:** `Create account` or `I already use Sigo`. The first names the new Account after the person in Lark, so that colleagues can find and mention them. The second signs in the usual way and links. An identity that belongs to another Account offers to switch to it. Accounts are never merged.
- **After a first sign-in with Lark, Sigo asks for a second way to sign in,** so that leaving the company does not cost the person their Account. [ADR-0130](./0130-an-email-alone-does-not-open-an-account.md) says when another provider may join an Account. This needs `Settings > Sign-in methods`, which no client has today.
- **Each connected Workspace has a sign-in link, such as `sigo.sh/lark/acme`.** Each company has its own Lark app, so Sigo must know the Workspace before it can open Lark, and the link says which one. Someone signed out goes straight to Lark, once; coming back without an answer waits for a press. A signed-in Member goes straight to the Workspace. Anyone else who is signed in links Lark to the Account they have open and gets no second one.
- **Connecting Lark names the link.** The name comes from the Workspace name, or from the company name when the first is taken or has letters outside the Latin alphabet. When neither works, the Owner sets up the link. The Owner can also give the link to Lark as the homepage of the company's app, so colleagues open Sigo from Lark Workplace.
- **The sign-in page remembers the Workspace.** `Continue with Lark` goes straight to Lark for the last Workspace. Without one, or after `Use another Workspace`, it asks for the Workspace name and also takes a pasted link. People only see the words Workspace name and sign-in link; code and the API call the last part of the link the **Workspace address**. An address is unique on the Service. After a change the old one keeps leading to the same Workspace and is never given to another, so nobody can take it over to imitate a sign-in page.

### Sigo keeps no person's Lark token (P4)

- **Sign-in asks Lark who the person is, and drops the token at once.** It never asks for `offline_access`, so Lark returns no renewal token. Lark adds every permission a person ever granted to the app, whatever the sign-in asked for: with an app that is also a Bot, a kept token could read and send that person's messages.
- **So any custom app of the company will do, a Bot's too.** Setup recommends a new app without permissions, because the Service holds the App Secret, and with it whatever the app may do as itself. Signing in needs no permission.

### Sigo does not notice that someone has left

- **The first version verifies a person once.** By the owner's decision of 2026-12-30 it does not look for people who resigned. The Owner removes them, as today, and `Workspace settings > Lark` says that leaving the company does not end access.
- **Access is paused only for a Member who did not verify in time** (see below).
- **Paused is not removed.** Membership, Tasks and history stay, and passing again restores access. Devices drop their local copy when they next connect. An agent that is running goes on, and cannot write to the Workspace. The Owner is told, can reassign or remove, and is told that an offline device keeps its copy until it connects.

### Changing the setup never locks a team out

- **Nothing takes effect until the Owner has signed in through the app** and Lark has named their company. A failure names the missing step.
- **Turning it on, or replacing the app, gives current Members 7 days.** Someone who joins later verifies at once. The old app works until the new one passes.
- **`Turn off verification` ends the requirement and keeps Lark sign-in.** `Remove Lark app` ends the sign-in: it says how many people have no other way in, and takes effect after 7 days in which they are told.
- It is a Business feature, open to everyone until billing ships. What a lapsed plan does is in [ADR-0127](./0127-workspaces-are-billed-and-personal-features-are-free.md).

### Ownership and enforcement (P2, P4)

| State                                                        | Owner                          |
| ------------------------------------------------------------ | ------------------------------ |
| Lark apps, Lark identities                                   | `accounts`                     |
| Whether a Workspace requires verification, and each deadline | `workspaces`                   |
| Whether a person may enter now                               | `WorkspaceGrants` (one answer) |

- **A paused Member leaves the verified roster.** Every path already asks it, so no client or route gets a check of its own.
- **One callback serves every company:** `/api/auth/callback/lark` on the API origin. The Service handles it before better-auth, whose providers are fixed at start. A single-use `state` that expires holds the app, the intent and the initiating client. PKCE is always used.
- The App Secret is encrypted at rest. It can be replaced and never read back.
- Lark international comes first. The region is stored from the first version.

## Considered options

- **Generic OIDC or SAML first.** Later: through AnyCross it depends on what the customer's Lark offers. The verification state here does not depend on Lark and can take another provider.
- **One app in the Lark marketplace.** Later: it needs ISV certification. Moving to it changes every `open_id`, so people verify once more.
- **Look for leavers every day.** Later. Asking the directory as the app finds a person who is there, and Lark documents `is_resigned` and `is_frozen` for an app that may read employment information. What it returns for someone who left is untested. Renewing a token per person instead is rejected: in a trial every token carried 44 permissions, and narrowing one did not narrow the next.
- **Verify each session.** Rejected (P1): it interrupts the CLI and background sync.
- **Let the company control the whole Account.** Rejected: it would own a person's Bots and Computers.

## Verified with a real app

On 2026-12-30, with one person and a custom app on Lark international that is also a Bot:

- Sign-in with PKCE through `https://accounts.larksuite.com/oauth/v3/token` works. Without `offline_access` in the request no renewal token came back.
- `tenant_key`, `open_id` and `union_id` came back, and `open_id` was the same in two sign-ins. `enterprise_email` was empty.

A second custom app, new and without any permission, on the same day and with the same person:

- Sign-in worked twice, before the app was published, for its owner. Colleagues still need the app published. The only scope was `auth:user.id:read`, and no renewal token came back.
- `open_id` was the same in both sign-ins and differed from the one of the first app. `tenant_key` and `union_id` were the same in both apps.
- Lark asked for consent in both sign-ins. The page names the company and offers `Use another account`.
- **App ID and App Secret can be checked without a sign-in,** by asking for a token as the app: `10014` for a wrong secret and for an unknown App ID, with different messages. Setup does this when the Owner saves.
- **Lark does not send a person back when the callback address is not registered (`20029`) or the App ID is unknown (`20028`).** It shows the code on its own page, so setup has to explain `20029` before the Owner leaves. A new address took up to a minute to work.
- A wrong App Secret during sign-in returns `20002` (`invalid_client`) from the token request.

Not tested: a browser signed in to two Lark companies, which the owner left out, and an app that is disabled. Sign-in handles any other failure with a general message that names the app's status as something to check.

## Order of work

1. Lark apps and identities in `accounts`, the callback, and sign-in on Web with a link.
2. Verification state in `workspaces`, and pausing through `WorkspaceGrants`.
3. `Workspace settings > Lark` and `Settings > Sign-in methods`, from boards drawn first.
4. The Workspace address, and `Continue with Lark` on the sign-in page of Web, Desktop and Mobile.
5. Joining automatically, replacing and removing the app.
