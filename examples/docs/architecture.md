# System architecture overview

Fathom's stack is three planes: the **fleet plane** (firmware + on-unit
agents), the **control plane** (scheduler, task queue, fleet API), and the
**data plane** (telemetry pipeline, warehouse maps, analytics).

## Control plane

The scheduler is the brain: it assigns pick tasks to units using a
zone-affinity strategy so units stay in a warehouse region and avoid
cross-traffic. It reads unit state from NATS subjects (`unit.*.heartbeat`)
and writes assignments to `unit.<id>.task`. State of record is Postgres;
NATS carries only ephemeral messages — if you need it tomorrow, it goes in
Postgres, not a stream.

The fleet API (Go) fronts everything. It is stateless; scale it
horizontally behind the ALB.

## Fleet plane

Each unit runs the `pilot` agent, which supervises firmware, streams
telemetry, and executes tasks as behavior trees. Firmware updates are staged:
`staged_rollout.max_fraction` caps the share of a site on a new version.
After the March 12 gripper incident this cap is enforced server-side.

## Data plane

Telemetry flows unit → collector → ClickHouse. Grafana dashboards sit on
top. Retention: raw frames 30 days, aggregates two years.

## Design principles

1. Units must degrade gracefully when the control plane is unreachable —
   they finish the current task and park.
2. Every remote-actuation path has a server-side guard (rollout caps, rate
   limits, watchdogs).
3. Boring technology: Postgres, NATS, Go, and nothing exotic in the hot path.
