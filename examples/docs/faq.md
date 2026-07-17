# Internal FAQ

## How do I get access to production Grafana?

You already have it if you are in the `eng` Okta group — use SSO. Edit
rights require the `observability` group; ask in `#eng-general`.

## Why did my task get stuck in `queued`?

Usually the target unit's zone is saturated. Check the zone queue depth
dashboard. Since scheduler 3.4 rebalancing is automatic; if a task sits
queued for more than 10 minutes, that is a bug — file it.

## Can I run a unit's firmware in simulation?

Yes — `fleetctl sim start --firmware <version>` boots the firmware image
against the simulated warehouse. The sim covers motion and picking but not
battery chemistry, so charge-related bugs won't reproduce there.

## Who approves firmware releases?

Two sign-offs: the firmware lead (Deniz Aksoy) and whoever is on-call for
the fleet plane that week. Nothing ships to more than 10% of a site without
a soak report attached to the release issue.

## Where do error codes come from?

The registry lives in `proto/errors.proto`; the API reference mirrors the
common ones. Never invent an ad-hoc error string — add a code to the proto
and regenerate.

## What is the retention on telemetry?

Raw frames 30 days, aggregates two years (see the architecture overview).
For anything needed longer, write it to Postgres.
