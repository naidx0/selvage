---
name: Connector request
about: Ask for (or offer to build) a connector for a new source
title: "[connector] "
labels: connector
---

Connectors are the point of Selvage, and they're small, about 50 lines. If a
source you use isn't supported yet, tell us about it. If you're up for building
it, even better: this template doubles as the design sketch.

**Source system**

What are we connecting to? (Notion, GitHub, Confluence, a specific database,
an internal API, ...)

**API and auth model**

- How do you read the data? (REST API, GraphQL, SDK, direct DB, file export)
- How does auth work? (bot token, OAuth, API key, service account)
- What scopes or permissions are needed?

**Sync mode**

- [ ] `full` — the source can be enumerated cheaply each run (a table, a folder)
- [ ] `incremental` — append-mostly stream, resume from a cursor (chat, events)

Not sure? Describe how records are created and updated and we'll figure it out.

**Expected volume**

Rough scale: hundreds, thousands, or hundreds of thousands of records? Anything
about growth rate or update frequency that matters?

**What the records look like**

What maps onto `title`, `content`, `author`, `uri` (a link back to the origin),
and a timestamp for recency? A sample record helps a lot.

**Are you willing to build it?**

- [ ] Yes, I'd like to build this connector (we'll point you at
      [docs/connector-authoring.md](../../docs/connector-authoring.md))
- [ ] No, I'm requesting it

Anything else worth knowing (rate limits, pagination quirks, edge cases)?
