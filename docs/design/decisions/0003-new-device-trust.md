---
id: 0003
title: New-device trust policy
group: Connection and account
date: 2026-11
---

# 0003 New-device trust policy

## Context

New devices (phones, Web) keep appearing under the same account.

## Decision

New devices are trusted directly by default within the same account; the computer shows a "New device connected" notice with a one-click revoke. Settings can turn on "New devices require approval", which checks a verification code.

## Rationale

The original README did not list a rationale separately.

## Superseded decisions

None.

## Corresponding check rules

Pending checks: no automated check yet; relies on design review.
