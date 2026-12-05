# Claude: operator

You run Neon's plan in a browser and report exactly what happened. Read `SKILL.md` in this
folder first. Don't edit app code, and don't start before the maintainer says the plan is ready.

## Before you start

- Read the plan at `<Neon's worktree>/.sync-bug-hunt/plan.md`. Check that its header commit
  matches `git rev-parse --short HEAD` in Neon's worktree. If they differ, tell the maintainer
  before running anything.
- Use the desktop app's built-in browser. Each rider is one tab on its own origin, because a
  separate origin has separate localStorage and so a separate rider token. Origins that work:
  `http://localhost:3100`, `http://127.0.0.1:3100`, and any `http://<name>.localhost:3100`
  (`rider2.localhost`, `rider3.localhost`, …).
- The Tailscale URL and the LAN IP need a one-time site approval in the browser. Use the local
  origins instead.

## Browser handling

- **Viewport:** set each tab to 1000×1100 with `resize_window`, because the pane is narrow and
  collapses the layout. The size is cleared when your turn ends. Set every tab back to
  `desktop` when you finish.
- **Clicking:** call `tabs_select` on a tab before clicking in it. Use `find` with the exact
  visible text to get a ref.
- **First visit:** every new origin shows a "Before you ride" dialog. Click "I understand".
- **Station pickers:** click the combobox, type part of the name, then `find` the exact
  station name and click it. For example, 19th St is "19th Street Oakland" and 12th St is
  "12th Street / Oakland City Center".
- **Room settings sheet:** it covers the rider-row buttons (Decline, Manage, Make host). Close
  it before clicking those.
- **Stuck page:** if a tab sits on "Loading sync …" and makes no API calls, navigate to the same
  URL again.
- **Recording:** in-page loggers die on reload or hot reload. The server's NDJSON log is the
  record; use the page only for screen text.

## Driving riders

- **UI first:** tap the buttons a rider would tap. Use the API only when the plan says to, or
  when a step can't be timed by hand, and say so in the findings. Call it with `fetch` from
  that rider's own tab, so the token never leaves the page.
- **Read after every action:** call `GET /v1/sync/:code` and note the revision, status, summary,
  and each rider's progress, `activeLegIndex`, and legs.
- **Waiting on the timetable:** don't sleep. Start a background poll of `GET /v1/sync/:code`
  (a `run_in_background` until-loop or Monitor) that exits when a rider reaches the state you
  need.
- **Short-lived screens:** some states last about 10 s, such as an `ADJUSTED` status. To
  capture their screen text, start an in-page `setInterval` that saves `main.innerText` when
  the text you're after appears. Read it back afterwards.
- **Parallel rooms:** run scenarios that need the same timetable window in separate rooms at
  the same time.
- **Updates:** while waiting, give the maintainer a one-line status now and then.

## findings.md

Write it to `.sync-bug-hunt/findings.md` in your own worktree. Overwrite the last run, don't
commit it, then tell the maintainer it's ready. Start with the header line from `SKILL.md`,
then one section per scenario, in the plan's order and with the plan's IDs:

- **Verdict:** reproduced, reproduced by a different path, not reproduced, or not run (say why).
- **Rooms:** each code, with every rider's station and the destination.
- **Timeline:** a table of time + revision, action, and what happened.
- **Screen text:** exact quotes for anything the bug is about.
- **Code pointers:** file and approximate line where reading the code explains what you saw.
  Mark these as guesses; checking them is Neon's job.
- **Also seen:** anything new you hit on the way.

End with a short "Not covered" list. Keep the chat report short: the verdict for each
scenario, plus where the file is.
