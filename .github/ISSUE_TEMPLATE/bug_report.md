---
name: Bug report
about: Something isn't working the way the docs say it should
title: "[bug] "
labels: bug
---

**What happened**

A clear description of the bug.

**Expected vs actual**

- Expected:
- Actual:

**Steps to reproduce**

1.
2.
3.

**Environment**

- OS:
- Node version (`node -v`):
- Docker version (`docker --version`):
- Selvage version or commit:
- `SELVAGE_EMBEDDINGS`: local / openai

**Config shape**

Paste the relevant part of `selvage.config.json` with **secrets removed**.
Selvage keeps secrets in env vars, so the config itself should be safe to share,
but double-check.

```json

```

**Logs**

Relevant output from the failing command. Selvage logs to stderr; include it.
For search issues, the `signals` line under each result (or `--json` output) is
the most useful thing you can attach.

```

```
