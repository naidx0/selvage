# Release notes

## fleet-api 2.19 — 2026-06-30

- New `firmware` filter on `GET /units`.
- `429` responses now include `Retry-After` (was undocumented behavior).
- Task priority 5 is reserved for incident tooling; API tokens without the
  `fleet:admin` scope get `403` when setting it.

## scheduler 3.4 — 2026-05-18

- Zone-affinity strategy now rebalances when a zone's queue depth exceeds
  3× the site median. Removes the manual `fleetctl rebalance` step.
- `--scheduler-strategy=greedy` is deprecated and logs a warning; removal
  planned for 4.0.

## pilot agent 1.22 — 2026-04-09

- Watchdog thresholds moved from firmware constants to server-pushed config
  (`--watchdog-gripper-ms`), an action item from the 2026-03-12 postmortem.
- Telemetry frames are batched; `--telemetry-sample-rate` now applies
  per-batch instead of per-frame.

## firmware 4.12.0 — 2026-04-02

- Re-lands the fast fault detection from 4.11.0 behind cold-start-aware
  logic. Soak-tested against the new HIL cold-start suite for 14 days.

## firmware 4.10.3 — 2026-02-20

- Stability release. Current fleet-wide baseline.
