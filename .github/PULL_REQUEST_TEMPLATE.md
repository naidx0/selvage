<!-- Keep PRs small and single-purpose. -->

## What

What does this change do?

## Why

The problem it solves or the reason for the change. Link any related issue.

## Gate

Both must pass (the integration suite needs the Docker DB from `npm run setup`):

```
npm run typecheck && npx vitest run
```

Paste the tail of the output:

```

```

## Checklist

- [ ] Scope is small and single-purpose
- [ ] Tests added or updated for behavior changes (bug fix includes a
      reproducing test)
- [ ] Docs updated in this same PR (README / docs / comments / `.env.example`)
      if the change made any of them wrong
- [ ] Matches existing code style; no new dependencies without prior discussion
- [ ] For a new connector: pure exported normalization fn + fixture test,
      Zod `validateConfig`, secrets from env (see
      [CONTRIBUTING.md](../CONTRIBUTING.md))
