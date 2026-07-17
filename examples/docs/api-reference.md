# Fleet API reference

Base URL: `https://api.fathom.example/v2`. All endpoints require a bearer
token with the `fleet:read` or `fleet:write` scope.

## Endpoints

### GET /units

List registered units. Filters: `site`, `status` (`idle|picking|charging|fault`),
`firmware`. Paginated with `cursor`/`limit` (max 200).

### POST /units/{id}/tasks

Enqueue a pick task. Body: `{ "sku": string, "bin": string, "priority": 1-5 }`.
Returns `202` with a task id; poll `GET /tasks/{id}` for status. Tasks in a
`fault` state include a machine-readable `error_code` (see the error registry
below).

### POST /units/{id}/firmware

Stage a firmware update. Guarded by the `staged_rollout.max_fraction` config —
requests exceeding the fraction return `409 ROLLOUT_LIMIT`.

## Configuration flags

| Flag | Default | Notes |
|------|---------|-------|
| `--enable-telemetry` | on | Streams unit telemetry to the collector. |
| `--telemetry-sample-rate` | `0.2` | Fraction of frames kept. Raise during incidents. |
| `--watchdog-gripper-ms` | `900` | Servo watchdog. Do not lower below 700 without a cold-start soak test (see the 2026-03-12 postmortem). |
| `--scheduler-strategy` | `zone-affinity` | Alternatives: `greedy`, `round-robin`. |

## Error registry (excerpt)

| Code | Meaning |
|------|---------|
| `ERR_GRIPPER_TIMEOUT_0x2F` | Servo watchdog fired during gripper actuation. |
| `ERR_BIN_MISREAD_0x11` | Barcode scan confidence below threshold. |
| `ERR_PATH_BLOCKED_0x08` | Local planner found no traversable path for 30s. |

Rate limits: 600 requests/minute per token. `429` responses carry a
`Retry-After` header.
