# Engineering onboarding

Welcome to Fathom Robotics. This guide gets a new engineer from empty laptop
to first merged PR.

## Day one: accounts and access

Ask your onboarding buddy to add you to the `eng` group in Okta. That grants
GitHub org membership, AWS SSO, and Grafana. Slack channels to join:
`#eng-general`, `#deploys`, `#incidents`.

## Development environment

We develop on macOS and Linux. Install mise (we pin tool versions in
`.mise.toml`), Docker Desktop, and the AWS CLI. Then:

```bash
git clone git@github.com:fathom-robotics/fleet.git
cd fleet
mise install
make bootstrap
```

`make bootstrap` starts local Postgres and NATS containers, seeds fixture
data, and runs the test suite once to verify the toolchain. It should finish
in about six minutes. If it fails on the `protoc` step, you are missing the
protobuf compiler — `brew install protobuf` and re-run.

## Secrets

Local development uses fake credentials from `.env.development` — never real
ones. Staging and production secrets live in AWS Secrets Manager and are
injected at deploy time. If you find yourself pasting a real secret into a
file, stop and ask in `#eng-general`.

## Your first week

- Ship a small PR by Wednesday (there is a `good-first-issue` label).
- Read the [architecture overview](architecture.md) before touching the
  scheduler.
- Shadow one on-call handoff meeting (Mondays 10:00 PT).
