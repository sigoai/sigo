---
id: 0002
title: Computers attach to the account automatically after login
group: Connection and account
date: 2026-11
---

# 0002 Computers attach to the account automatically after login

## Context

Cross-device connections need the computer and phone placed under the same account, while keeping the trust boundary clear.

## Decision

After login, the computer attaches to the account automatically, and signing in on a phone shows "My computers". The relay co-signs a one-time credential in place of an invite code; the account and environment sessions remain two trust domains (see [domain model](../../domain-model.md)).

## Rationale

The original README did not list a rationale separately.

## Superseded decisions

Superseded: invite codes.

## Corresponding check rules

Pending checks: no automated check yet; relies on design review.
