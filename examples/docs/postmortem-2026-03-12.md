# Postmortem: fleet-wide gripper stalls, 2026-03-12

**Severity:** SEV-1 · **Duration:** 07:41–09:12 UTC · **Author:** Priya Raman

## Summary

Between 07:41 and 09:12 UTC, 34% of warehouse units repeatedly aborted pick
operations with `ERR_GRIPPER_TIMEOUT_0x2F`. Customer-visible impact: pick
throughput dropped 28% across three sites. No hardware damage.

## Timeline

- 07:41 — Alert `gripper_abort_rate_high` fires for site OAK-2.
- 07:55 — On-call confirms the aborts are software-initiated, error code
  `ERR_GRIPPER_TIMEOUT_0x2F` (firmware watchdog timeout, class 0x2F).
- 08:20 — Correlation found: all affected units run firmware 4.11.0 pushed
  the previous evening.
- 08:47 — Firmware rollback to 4.10.3 begins via staged rollout.
- 09:12 — Abort rate back to baseline. Incident closed.

## Root cause

Firmware 4.11.0 lowered the gripper servo watchdog from 900ms to 400ms to
speed up fault detection. Under cold-start conditions the servo's
self-calibration takes up to 620ms, so the watchdog fired mid-calibration
and the motion controller surfaced it as `ERR_GRIPPER_TIMEOUT_0x2F`.

## What went wrong

The watchdog change shipped without a cold-start soak test. Our hardware-in-
the-loop rig only exercises warm restarts.

## Action items

1. Add cold-start scenarios to the HIL suite (owner: Priya, done).
2. Watchdog thresholds become config, not firmware constants (owner: Deniz).
3. Alerting: page on `gripper_abort_rate_high` at 2× baseline, not 5×
   (owner: on-call guild, done).
