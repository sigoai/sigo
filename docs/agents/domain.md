# Domain Docs

How engineering skills and contributors should consult Sigo's domain documentation before exploring or editing code. Layout: **single-context vocabulary**.

## Read Before Exploring

- **`GLOSSARY.md`** (repository root): authoritative product and architecture terminology.
- **`docs/domain-model.md`**: context map, state ownership, consistency boundaries, and frozen domain language. Required reading before deciding where state lives or adding cross-context entrypoints.
- **`docs/adr/`**: read ADRs relevant to the area you are modifying (especially [ADR-0029](../adr/0029-english-only-product-and-terminology.md) for product language and layered host/target naming).

Although `contexts/*` separates bounded contexts in code, the product shares one unified language—so there is a single root `GLOSSARY.md` (no `GLOSSARY-MAP.md` and no per-context ADR directories).

If a referenced doc does not yet exist, continue silently rather than creating placeholder docs prematurely; record terminology or ADRs only once decisions are actually settled.

## Structure

```text
/
├── GLOSSARY.md
├── docs/
│   ├── domain-model.md
│   └── adr/
└── contexts/
```

## Use Glossary Terms

When referring to domain concepts in PR titles, issues, proposals, tests, or UI copy, use the canonical terms from `GLOSSARY.md` and `docs/domain-model.md`, and avoid terms listed under `_Avoid_`.

If a needed concept is missing from the glossary, check whether you are inventing unnecessary terminology or have uncovered a genuine domain gap worth adding to `GLOSSARY.md`.

## Flag ADR Conflicts Explicitly

Never silently override an existing ADR. If a proposal contradicts a settled decision, call it out explicitly:

> _Conflicts with ADR-0002 (account and relay replace invite codes), but worth revisiting because..._
