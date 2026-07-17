# Deploy runbook

Control-plane services deploy from `main` via GitHub Actions. Merging is
deploying — there is no manual release step for services.

## Normal deploy

1. PR approved + green CI → merge.
2. The `deploy` workflow builds images, pushes to ECR, and rolls the ECS
   services one task at a time.
3. Watch `#deploys` for the bot's canary verdict. The canary compares error
   rate and p95 latency against the previous version for 10 minutes.

## Rollback

Fastest path: re-run the `deploy` workflow from the last good commit
(`gh workflow run deploy.yml -f ref=<sha>`). Rollback is always
forward-deploying an old version, never mutating a running task.

Database migrations are expand/contract: schema changes must be backwards
compatible one version in each direction, so a rollback never needs a down
migration in production.

## Firmware deploys are different

Firmware goes through the staged rollout system, not GitHub Actions. Caps
are enforced server-side (`staged_rollout.max_fraction`, default 0.1). A
firmware rollback is `fleetctl firmware pin <site> <version>` and drains
within about 15 minutes as units cycle through charge docks.

## When paged mid-deploy

If the canary bot posts a red verdict, the deploy has already auto-paused.
Your job is to decide within 15 minutes: resume (false positive) or roll
back. When in doubt, roll back — see the incident guide in the on-call
handbook.
