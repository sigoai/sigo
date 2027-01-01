---
id: 0243
title: "The phone's side menu: the Spaces and the person, on every tab page, and several accounts that stay signed in"
group: Mobile (decided 2026-12-30)
date: 2026-12-30
---

# 0243 The phone's side menu: the Spaces and the person, on every tab page, and several accounts that stay signed in

> 2026-12-30, decided by the owner after using the app of [0234](./0234-the-phone-starts-with-terminals.md) on an iPhone and seeing seven drafts. Replaces the sheet of the Spaces in 0234 and the first page of Settings in [0236](./0236-settings-on-the-phone-have-the-pages-of-desktop.md). Boards: [`IOSSpaces`](../IOSSpaces.dc.html) (the side menu), [`IOSSettings`](../IOSSettings.dc.html), [`IOSAccounts`](../IOSAccounts.dc.html), [`IOSStateEmpty`](../IOSStateEmpty.dc.html) (signing in), [`IOSPair`](../IOSPair.dc.html), the bar of [`PhoneTerminals`](../PhoneTerminals.dc.html), [`IOSBotsList`](../IOSBotsList.dc.html) and [`IOSTasks`](../IOSTasks.dc.html), and the hanging panel of [`IPadSplit`](../IPadSplit.dc.html) and [`DuoOpen`](../DuoOpen.dc.html).

> Amended by [0267](./0267-a-device-that-waits-stands-in-the-middle.md) (2027-01-01): the first page is one line, `Scan to connect`, then the three ways to sign in as marks.

## Background

- **The owner could not find where to sign out, switch or see who is signed in.** Settings was a gear at the foot of the sheet of the Spaces, the sheet opened from the title of one tab page, and the title said the name of a Space. Three steps, and none of them said `you`.
- **From `Bots` and `Tasks` there was no way to it at all.**
- **Another account meant signing out first.** Whoever has one account at home and one at work signed in again each time.

## Decision

### The side menu

- **A round button with two lines stands at the top left of `Terminals`, `Bots` and `Tasks`.** The title stands beside it, without a chevron. Both open the side menu.
- **A swipe to the right anywhere on these three pages opens it too**, and the page moves with the finger. A swipe to the left, or a tap on the page, closes it. On a page behind them the left edge goes back, as everywhere on iOS. On a row of the list a swipe to the left keeps its harmless actions ([0014](./0014-swipe-harmless-actions-only.md)).
- **The menu is 322 wide and the page stays beside it**, so one sees where one was.
- **It holds what the sheet held**: `All Spaces`, each computer with its Spaces, then `New Space` and `Add computer` as rows. The chosen row lies on `fill-selected`; there is no tick. Every state of the sheet stays: loading, slow, no connection, a computer that is offline, lost, needs access or has no Space, and its removal.
- **On `Bots` and `Tasks` no row is marked**, because nothing there is narrowed to a Space. A tap on one leads to `Terminals` with that Space.
- **The person is the foot of the menu**: letter, name, gear. A tap opens Settings. Holding it opens the accounts.
- **The red dot for something that waits in another Space** moves from the title to the round button.
- **The buttons of these three bars are circles of glass**, as the system draws them.

### Wide screens

- **On iPad, and on iPhone Duo when it is open, there is no round button and no swipe.** The title keeps its chevron, on `Bots` and `Tasks` too, and the same list hangs from it as a panel, with the person as its foot. Upright and closed the Duo is a phone.

### Android

- **The same menu is the navigation drawer**, opened by the menu icon in the top app bar.

### Settings

- **The first page is the person** (letter, name, address in the middle), **what the plan has left today** in one card with 30 dots, the pages (`Account`, `Notifications` with `On` or `Off`, `Appearance`, `Keyboard`, `Models`), then `Switch account…` and `Sign out`, and the version.
- **`Plan` opens from its card.** A self-hosted server has no plan, so there is no card.
- **`Account` holds what one does seldom**: who this is, `Devices`, `Confirm computer sign-in`, `Server` when it is not Sigo's own, and `Delete account…`.
- **White cards on a gray ground**, in the dark lighter cards on the ground of a sheet, on every page of Settings. The sheet reaches up to the bar of the page behind it and stays as tall on every page.
- **The window of a wide screen has no first page**, so `Plan`, `Switch account…` and `Sign out` are on its Account page.
- **Signing out asks once**: `Sign out of zio-314?`, with `You go on as acme-zio.` when another account is on this phone, else `Your agents keep running on your computers.`

### Several accounts

- **More than one account stays signed in on a phone, and one is in use.** A tap on another one switches, without signing in. The phone then shows that account and nothing of the others.
- **`Accounts` is a small sheet**: each account with its letter, name and address, a tick at the one in use, and `Add account`. It opens from `Switch account…` and from holding the person in the menu. With one account it has that one and `Add account`.
- **`Add account` says first that nothing is lost**: `zio-314 stays signed in.` Then come the same ways as on the sign-in page.
- **Signing out ends the account in use only**, and the phone goes on with another one that is still signed in. Without one, the sign-in page opens.
- **When the account in use was ended from another place**, the sign-in page opens too. It has a quiet `Switch account…` as long as this phone has other accounts.
- **Scanning the code of a computer that belongs to another account** asks to switch, and says that the account in use stays signed in.
- **A notification from a computer of another account opens that account** when it is tapped. The question is one tap away, whichever account it belongs to.

### Signing in

- **The mark of Sigo in its dots, one sentence, and the ways in**: Apple, GitHub and Google, then `Scan code on computer`. Everything stands in the middle.
- **`You used GitHub last time`** stands above the buttons when this phone was signed in before.
- **The server is a quiet line at the bottom.** With a self-hosted server chosen, the code from a computer is the only way in, and the page says so.
- **When the server cannot be reached the page stays**, with the reason above the buttons. Someone who is signed in already does not see it: `Sigo cannot be reached`, `You are still signed in`, and `Try again`.

## Rationale

- P1: the person has one place, and it is one tap or one swipe away on every page of the first level. The question that brought this up, `who am I here, and how do I leave`, is answered on the first page of Settings.
- P1: a swipe is quick but not to be seen, so the button is there for everyone who does not know it.
- P1 before P3: several accounts cost a list and a sheet. Signing in again costs a minute each time, and hides what waits in the account one just left.
- P3: one list for the phone, the iPad and Android; only what opens it differs.

## Rejected alternatives

- **A fourth tab `Me`.** The owner found the bar too long. It would also take a place on every page for something that is opened once a week.
- **The letter of the person at the top left**, alone or beside the title. The owner did not find it clear enough, and it says nothing about Spaces.
- **A menu behind `…` at the top right.** What belongs to the chosen Space is there.
- **One account, and signing in again for another one.** The owner chose this first and asked for several shortly after, once it was clear that it can be done.
- **All accounts mixed in one list.** What belongs to work and what does not would stand side by side, and no row could say which computer it may reach.
- **Gray groups on a white sheet**, which 0236 had chosen for Settings. The first page has a person and a plan on it, and white cards keep them apart without lines.

## Not covered

- **Invitations to a Workspace and mentions in it reach only the account in use.** The service knows one account for a phone.
- **A reply to a mention that is still waiting for a connection is lost by a switch**, as by signing out.
- **The page where the address of a self-hosted server is typed** keeps its look.
- **An account that is not in use cannot be taken off the phone** without switching to it and signing out there. Its session is not renewed meanwhile: after the time that the server gives a session, one signs in again.
- **`Devices` on `Account` is not in the app**: the phone cannot read the trusted devices of a computer.
- **How the accounts look on a wide screen** is not drawn: the sheet stands in the middle, as wide as on the phone.

## Superseded old decisions

- [0234](./0234-the-phone-starts-with-terminals.md): the sheet that the switcher opens, its foot with three buttons, the chevron on the phone, the red dot beside the title, and plain icons without glass in the bars of the three tab pages.
- [0236](./0236-settings-on-the-phone-have-the-pages-of-desktop.md): the first page as the person and four rows, `Plan` inside `Account` on the phone, the gray groups on a white ground, and the sheet that is as tall as what it holds.
- [0235](./0235-wide-screens-put-the-list-beside-what-is-open.md): the switcher on `Terminals` only. The list that hangs from it stays.
- [0110](./0110-ios-boundary-states-closure.md): the example of a question on the sign-in page, with its caption.

## Corresponding check rules

- [Rules: phone and tablet](../rules/phone.md): T3, T7, T9, T10, T12 and T14. `design:check` covers the boards, their tokens and the sample data.
