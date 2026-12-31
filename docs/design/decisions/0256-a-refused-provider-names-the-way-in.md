---
id: 0256
title: "A sign-in that an existing account refuses names the way in, and offers to add the refused one"
group: Connection and account (decided 2026-12-31)
date: 2026-12-31
---

# 0256 A sign-in that an existing account refuses names the way in, and offers to add the refused one

> 2026-12-31. The owner met `Sign-in did not complete. Please try again.` on staging and asked for best practice. Decided by an agent on delegation; **the owner has not reviewed the screens yet**. The rule is in [ADR-0130](../../adr/0130-an-email-alone-does-not-open-an-account.md). Boards: [`WebPair`](../WebPair.dc.html) (`mode=webExists`), [`DeskSignInMethods`](../DeskSignInMethods.dc.html) (`state=refused`).

## Background

The email belonged to an account that signs in with Apple. The page asked for another try with Google, which could never work, and marked Google as `Last used`.

## Decision

- **The page says what is so and what to do:** `This email already has a Sigo account. Continue with Apple to use it.` It is not in red, because nothing broke.
- **The way into that account is the first button and the filled one.** The others stay. `Last used` is not shown here, since it would point at the way that was refused.
- **When the methods are not known, it says `Sign in the way you did before.`** and the buttons stay as they are.
- **After signing in, one question:** `Add Google to your account?` with `Next time you can sign in with Apple or Google.`, `Not now` and `Add Google`. It is asked once, in the tab where it happened.
- **The phone uses the same sentence** in the place of its sign-in problem.

## Rejected alternatives

- **Go to the right provider without asking.** The person chose Google and would land on the page of Apple without a reason.
- **Show only the way that works.** Someone who wants another account would have no way on.

## Superseded old decisions

None.

## Corresponding check rules

`pnpm design:check`. The flow is covered by `tooling/tests/account-exists.spec.ts`.
