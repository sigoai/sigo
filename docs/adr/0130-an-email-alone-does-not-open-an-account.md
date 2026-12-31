---
status: accepted
---

# An Email Alone Does Not Open an Account

Date: 2026-12-31. Decided by the agent on delegation from the owner, under the brief "no regard for history, large changes are fine, best practice". Amends [ADR-0128](./0128-lark-verification-guards-a-workspace.md) (sign-in methods). Screens: design decision [0256](../design/decisions/0256-a-refused-provider-names-the-way-in.md).

A person with an account that signs in with Apple chose Google with the same email. The page said `Sign-in did not complete. Please try again.`, and trying again could never help. The rule behind it also depended on an unrelated switch: with Lark enabled a second provider was always refused, without Lark it always joined the account.

## Decision

- **One rule, whatever else is enabled (P2).** A provider that is new to an account joins it by email only when the provider runs that mailbox. Today that is Google for `gmail.com`: Google never gives such an address to a second person. The account's own email must be verified too.
- **Every other match is refused until the person signs in the way the account knows (P4).** GitHub keeps an email verified after its mailbox is gone. A company gives the address of someone who left to the next person, and an Account holds that person's own Bots and Computers. Google for a company domain and Apple are therefore refused as well.
- **The refusal names the way in (P1).** The answer is `account_exists` with the refused provider and the methods of the account. The methods are named only to someone whose provider verified the email. Otherwise the answer names none.
- **After that sign-in, Web asks once whether to add the refused provider.** It uses the ordinary flow of `Settings > Sign-in methods`, with the consent of the provider, so there is no second way to link.
- **Sign-in methods no longer wait for Lark.** Without them nobody could add a second provider.
- **All clients use the same answer.** Web and the page of a self-hosted Service show it above the buttons. iOS shows it for the native sheet of Apple. In the browser of a phone, and there only, a page of the Service says it, because the browser returns to the app without the reason.

## Considered options

- **Join whenever both emails are verified,** as before without Lark. Rejected: the two cases above let a former holder of an address into the account of the next one, or the other way round.
- **Refuse always, Gmail too.** Rejected (P1): it protects nothing there and stops the most common case.
- **Trust Google for company domains.** Google vouches for the address, not for who holds it over time. Rejected.
- **Keep the refused identity on the Service and link it after the next sign-in.** Rejected (P3): it stores a pending credential to save one press.

## Consequences

- In production, where Lark is off, GitHub, Apple and Google for a company domain no longer join an account by email. People who already added them notice nothing.
- An older client shows its general failure message.
- A CLI sign-in on a self-hosted Service without Web still ends as denied, without the reason.
