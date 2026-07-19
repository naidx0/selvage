-- Sample table for trying the postgres connector ("bring your own database").
-- Load it into any Postgres, e.g. the bundled one:
--   docker exec selvage-db psql -U selvage -c 'CREATE DATABASE sample'
--   docker exec -i selvage-db psql -U selvage -d sample < examples/postgres-seed.sql
-- then set SELVAGE_PG_SOURCE_URL=postgres://selvage:selvage@localhost:5433/sample and add
-- the source shown in docs/connector-authoring.md to selvage.config.json.

CREATE TABLE IF NOT EXISTS support_tickets (
  id         SERIAL PRIMARY KEY,
  subject    TEXT NOT NULL,
  body       TEXT NOT NULL,
  agent      TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO support_tickets (subject, body, agent, updated_at) VALUES
('Unit OAK2-114 stuck at charge dock',
 'Customer reports unit OAK2-114 has been parked at the charge dock for 3 hours. Diagnostics show battery at 100% but the scheduler never reassigned it. Workaround: fleetctl unit release OAK2-114. Root cause was a zone rebalance race fixed in scheduler 3.4.1.',
 'Deniz Aksoy', '2026-05-20T10:00:00Z'),
('ERR_BIN_MISREAD_0x11 spike on aisle 7',
 'Site reported a spike of ERR_BIN_MISREAD_0x11 on aisle 7. Field tech found glare from a new skylight washing out barcodes between 11:00 and 13:00. Fix: matte bin labels, and the vision team raised the scan-confidence retry count.',
 'Priya Raman', '2026-06-11T15:30:00Z'),
('API tokens returning 403 on priority 5 tasks',
 'Integration partner asks why task submissions with priority 5 started returning 403. Answer: since fleet-api 2.19, priority 5 is reserved for incident tooling and needs the fleet:admin scope. Partners should use priorities 1-4.',
 'Marta Silva', '2026-07-02T09:15:00Z'),
('How to export telemetry for a single unit',
 'Customer wants raw telemetry for one unit for an insurance claim. Raw frames are retained 30 days in ClickHouse. Use the grafana explore view with unit_id filter, or fleetctl telemetry export --unit <id> --from <date>. Anything older than 30 days only exists as aggregates.',
 'Deniz Aksoy', '2026-04-28T13:45:00Z'),
('Firmware pin not draining at site BER-1',
 'Site BER-1 pinned firmware 4.10.3 but 12 units still ran 4.11.0 after an hour. Cause: those units had not cycled through charge docks. Expected drain is ~15 minutes only under normal charge rotation; busy sites take longer. Doc updated.',
 'Priya Raman', '2026-03-14T08:20:00Z');
