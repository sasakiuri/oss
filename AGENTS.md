# Parallel development

- Read the relevant workspace instructions and CONTRIBUTING.md. Use a separate
  local task branch and worktree per task, based on the latest `origin/1.x`.
  Agree on one writer for shared files, especially the root lockfile.
- Before editing, reserve the files or directories you own with
  `npm run work:claim -- packages/nilay-news` (replace the example path).
  Use the smallest scope you need. A new claim replaces your previous list.
  Pass `-- --list` to see local work and `-- --release` when finished.
  Separate clones do not share claims. Assign each remote agent a distinct
  path list in its task and give shared files to the integrator.
- Check your own edits with `npm run work:claim -- --check` before handing
  them off. For an integration task, append its remote base ref. Coordinate
  changes outside your scope with the other writer before expanding it.
- With authorization to publish as @sasakiuri, use a direct, fast-forward
  push to `1.x` by default. Do not open a PR or start hosted CI per task.
  Other contributors use the PR workflow. Never force-push or delete `1.x`.
- Run `git fetch origin 1.x` and `npm run test:changed` before publishing.
  Check the plan with `npm run test:changed -- --dry-run`. Run relevant
  integration or browser tests for changed behavior. Report any skipped checks.
- One integrator reviews the combined diff and pushes with
  `git push origin HEAD:1.x`. If the remote advances, rebase your local work
  on the new tip, preserve concurrent changes, and rerun affected tests.
- Reserve integration branches for large, coupled changes and Dependabot
  batches. Squash tasks into the batch. Rebase the final PR onto `1.x`.
  Hosted CI is optional for every merge into `1.x`, including batch PRs.
- Run hosted checks and deployments only when requested. Before a release,
  run and approve the full CI workflow on the final `1.x` commit. Version
  and Release verify that exact commit before tagging or publishing.
