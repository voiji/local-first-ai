# Lane board

How parallel lanes are run here: the standing policy. **Open work does not live in
this file**: it lives in `bd` (beads), and [`docs/PARKED.md`](docs/PARKED.md) ("The
board") states how a row is written and that board writes happen on the main branch only.

## Standing policy

A **lane** is a git worktree with its own `node_modules` and its own reserved port
(`scripts/lane.sh new <name>`). Never share `node_modules` between lanes — it is
per-checkout, and sharing breaks every spec in the losing lane with a
dynamic-import error that reads like a code regression.
`lane.sh new` starts that install from a reflink clone of the main checkout's `node_modules` where the filesystem allows it (the clone is copy-on-write, so the lane still owns its tree); `LANE_NO_CLONE=1` forces the plain install.

Lanes **default and proceed**: they log assumptions as **Needs a human** entries
rather than asking, and park only for destructive or irreversible actions,
licensing or product decisions, and real scope changes.

A CPU-bound suite runs ONE at a time via `scripts/e2e-lease.sh with <lane> -- <cmd>`.
Concurrent runs starve each other into uniform false failures that are
indistinguishable from real findings until you dig.

Honest limit: a lane is a worktree plus a series of dispatches, not a daemon. There
is no per-lane loop unless one is scheduled deliberately.

## Lane teardown — run this BEFORE declaring a session closed

Removing worktrees is not teardown. Processes started inside a lane outlive the
directory, and agent and shell handles outlive the work.

```sh
# 1. anything still running from a lane? Name your own dev server and test runner.
ps -eo pid,etime,command | grep -iE "<dev server>|<test runner>" | grep -v grep
lsof -nP -iTCP -sTCP:LISTEN | awk '$9 ~ /:32[0-9][0-9]$/ {print $1,$2,$9}'   # lane ports, at the default LANE_PORT_BASE
# 2. leftovers
scripts/lane.sh list             # worktrees still on disk, and the port each holds
scripts/e2e-lease.sh status      # a lease nobody released
# 3. branches: verify merged BEFORE deleting
scripts/lane.sh prune            # lists only; it removes nothing without --yes
```

**Distinguish handles from processes.** A finished agent that left a handle costs
nothing; a dev server still bound to a lane port costs a port and CPU. Only the
second needs killing. A long-lived process in that `ps` output that no lane started
is the user's, not a lane leak — do not kill it.

### Why handles leak, and what reduces it

- **Stalled agents are the main source.** A no-progress watchdog reports the agent
  as failed, but the harness never sees a clean exit, so the handle stays.
  **Mitigation: one finding per agent, not two or three.** Shorter agents have a
  smaller stall window.
- **Stop a stalled agent explicitly** rather than treating the failure notice as
  terminal.
- **Run known-duration work in the foreground.** A gate run of a few minutes is
  deterministic; it does not need a background handle.
- **A rotated secret outlives a process.** Anything started with the old value
  must be restarted, or it runs on an invalidated credential and fails
  confusingly later.

## Lanes

`scripts/lane.sh list` prints the live lane table: each worktree and the port it
holds.

## Queue

_What is waiting on the single-holder suite lease._

