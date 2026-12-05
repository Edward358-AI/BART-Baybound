# Neon: planner and judge

You write the test plan, and after Claude's run you write the final bug spec. Read `SKILL.md`
in this folder first. Don't edit app code at any point in the loop, and don't start fixing
after the spec.

First work out your step ("Which step is mine" in `SKILL.md`) from your own
`.sync-bug-hunt/plan.md` and `spec.md` and `<Claude's worktree>/.sync-bug-hunt/findings.md`.
If you're waiting on Claude, say so in one line and stop.

## Step 1: plan.md

Start the run by deleting your old `.sync-bug-hunt/spec.md`, if there is one. Use any focus
text the maintainer typed after the command to choose what to test. Work from the room logs (`apps/backend/logs/sync/*.ndjson`), the Train Sync code,
`docs/sync-rework.md`, and any bugs the maintainer hands you. Write one scenario per suspected
bug:

- **ID and title:** `S1`, `S2`, … with a one-line title.
- **Hypothesis:** the suspected bug, plus the file and line you think causes it. Label it as a
  hypothesis.
- **Riders:** how many, each one's station, the destination, and any room settings.
- **Timing:** when in the timetable it has to run, for example "when the next Yellow train is
  10 min or less from 12TH". Claude runs on live trains, so a step that needs a train 25 min
  away can't happen sooner.
- **Steps:** numbered, one rider action each. Say whether it's a UI tap or an API call; for an
  API call, give the body.
- **Watch for:** the exact field values or screen text that would confirm the bug or rule it
  out.

Keep each room within the rider limit. Group scenarios that need the same timetable window so
Claude can run them side by side in separate rooms.

Write `.sync-bug-hunt/plan.md` in your worktree, overwriting the last run. Its first line is a
new run line (format in `SKILL.md`). Make sure your dev servers on `3100` / `4100` are running
the commit in that line, then tell the maintainer the next step is `/sync-bug-hunt` in
Claude's chat.

## Step 3: spec.md

Read Claude's findings at `<Claude's worktree>/.sync-bug-hunt/findings.md` (its first line
matches your plan's run line, or you wouldn't be on this step). Check every claim against that
room's NDJSON log and the code, and mark it:

- **confirmed:** the log shows it.
- **contradicted:** the log shows something else. Say what.
- **not in log:** screen-only, or the log doesn't record it.

Then write the spec, one entry per real bug:

- **ID, title, and severity:** `S-1`, `S-2`, …; severity is breaks a sync, misleads a rider, or
  cosmetic.
- **Evidence:** room code, revisions, and the log lines that show it.
- **Steps to reproduce:** the shortest path that actually worked.
- **Expected vs actual.**
- **Root cause:** file and line, and a suggested fix direction. Not a patch.
- **Test to add:** the test case that would catch this bug: a name describing the behavior,
  which package it goes in, the inputs (riders, trips, live times, actions), and the expected
  result. Whoever fixes the bug writes this test first ("After the loop" in `SKILL.md`).

Put findings the log contradicts at the end, under "Rejected", each with its reason.

Write `.sync-bug-hunt/spec.md` in your worktree, starting with the plan's run line copied
exactly, and tell the maintainer it's ready. That ends the loop; the maintainer decides what
gets fixed.
