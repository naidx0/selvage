# Security policy (engineering excerpt)

## Credentials

- Humans authenticate via Okta SSO everywhere. No shared accounts.
- Service credentials come from AWS Secrets Manager, injected at deploy
  time, rotated automatically every 90 days.
- A leaked credential is a SEV-2 by default: rotate first, investigate
  second. Rotation runbooks live next to each service's README.

## Remote actuation

Anything that makes a robot move remotely requires: a scoped token
(`fleet:write`), a server-side guard (rate limit, rollout cap, or watchdog),
and an audit log entry. This is policy, not convention — reviews block on it.

## Dependency and supply chain

- Dependabot PRs auto-merge after CI for patch bumps; minor/major bumps need
  a human.
- Container images build from our mirrored base images, never straight from
  Docker Hub.

## Reporting

Suspected compromise or vulnerability: post in `#security` (private) or
email security@fathom.example. Do not open a public GitHub issue for
security reports.

## Laptops

Disk encryption and screen lock are enforced by MDM. Production data never
lands on laptops — use the redacted fixture sets for local work.
