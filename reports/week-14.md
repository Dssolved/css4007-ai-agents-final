# Semester Week 14 Progress Report

## Completed Work

- **The agent loop** (`src/agent/loop.ts`). A conversation is the session (plan, journal, checklist) plus the messages and the list of what the person asked for. The model records every separate request with `track_request` ("gym twice" → 2 times), passes `request_id` with every change, and closes a request without changes with `close_request` (`answered` — it needed only words; `left_open` — with a reason the person reads). `finish` is refused while a request has neither enough changes (done or waiting; rejected ones do not count) nor a reason. What happened to each request is computed by code from the journal and the checklist, not taken from the model's reply.
- **Re-planning.** After a rejection the model gets the broken rule and tries another way; the same change cannot be offered twice. The person's "no" on the checklist is a turn too (`answerChecklist`): unticked items and the person's words go back to the model, the request opens again, and the model re-plans it or closes it with a reason.
- **Stop conditions, by code:** `finished`; `unfinished` (finish refused three times); `repeating` (three repeats of an already made or refused change); `no_finish` (the model answered twice in plain text — the first time it gets a reminder); `round_limit` (12 rounds).
- **The morning and the week by state.** How much a day can hold now depends on the person's state: after a short night today and tomorrow hold 0.75 of a normal day, with sleep debt the coming week 0.85, with the reasons in plain words; the overload warning and the autonomy tier use it. Three read tools (`src/tools/day.ts`): `get_today` (fixed things in order, the rest, what is due soon, what slipped, what the day can hold now), `week_balance` (seven days with everything pending counted in: too full, big-event days to keep light, what could move) and `find_room` (the days a task fits, by the same check as `move_task`). After `week_balance`, the first `finish` comes back once with the days still too full.
- **The agent chooses its comparison window** (`src/analytics/change.ts`). Code finds the day a metric moved to a new level, and a change in life where several metrics moved together. `find_change` gives the model the usual before the change and the level after it; `get_baseline` warns when its window runs across a change and says which window to take instead.
- **Fixes from last week's live run:** "notes were read" is said once on top of the checklist; anything the agent puts on the day of an exam or a hand-in is a warning; a proposal gets only the findings about its own task; a habit added again on the day it is already planned is a duplicate.
- Three new scenarios with a real model (`npm run plan-week`, `npm run morning`, `npm run what-changed`), records in `reports/experiments/week-14-*.md`. 21 new tests (81 in total, all offline), most with a scripted model.
- **Paper selected** (`reports/paper-selection.md`): *Adaptive Evaluation of Out-of-Band Defenses Against Prompt Injection in LLM Agents* (arXiv 2606.26479, 25 June 2026).

## Important Commits

- Commit hash: 5533972
- Description: the agent loop — requests tracked as a list, finish refused until each has an outcome, re-planning after a rejection or the person's "no", stop conditions
- Link: https://github.com/Dssolved/css4007-ai-agents-final/commit/5533972

- Commit hash: c7972d4
- Description: the morning and a lighter week by state — `get_today`, `week_balance`, `find_room`; a day holds less after a short night and with sleep debt
- Link: https://github.com/Dssolved/css4007-ai-agents-final/commit/c7972d4

- Commit hash: 3f41fa3
- Description: the agent chooses its comparison window — `find_change`, and `get_baseline` flags a "usual" that runs across a change
- Link: https://github.com/Dssolved/css4007-ai-agents-final/commit/3f41fa3

## Current Functionality

With gemini-3.5-flash-lite and the fictional person (Mira, "today" Sunday 2026-11-22):

- **Brain dump → sort my week** (`week-14-brain-dump.md`): all eight requests were tracked, "gym twice" was planned 2 of 2 — the code rejected the gym on Thursday (a course evening closes the gym window), and the model moved it to Wednesday. The exam day stayed free. Seven changes wait on one checklist with "notes were read" said once on top; under the reply the person sees a list per request made by code.
- **The morning** (`week-14-morning.md`), on Mira's own crowded week, two turns of one conversation: "What do I have today?" — a warm, correct answer: nothing left today, a short night, rest. "The week feels like too much" — `week_balance`, `find_room` for six tasks, a chore moved off the overloaded Wednesday; after the code sent the first `finish` back, the model also took the bike light off the overloaded Monday.
- **What changed lately** (`week-14-what-changed.md`): the code finds the planted start of Mira's heavy weeks on its own day (2026-11-09, from six metrics) and nothing before it. In both runs the model called `find_change` first, compared with her usual before the change (once with `get_baseline` until 2026-11-03, the day before energy moved) and named the date; none of the windows it used mixed the two periods (checked by code).

## Problems Encountered

- In the first brain-dump run the model put a gift on the exam day and told the person it was on Wednesday — the reply was wrong about the day, while the code's list was right.
- A warning about one pending item stuck to every later proposal ("big day" on Monday and Tuesday), because the plan check looked at the whole plan with everything pending.
- The model added "Gym (1)" on Monday, where Mira's repeating gym already was: duplicates of repeating habits were not checked at all.
- Lightening the week: in the first morning run the model moved one small task and finished. In the second it left Wednesday too full and did not say why, and it moved the bike light to *today* — a day with no room left after a short night.
- `find_room` first listed a day that was already over what it could hold now as a fit, and did not treat the day of a hand-in (a big task due that day, without a time) as a big day.
- A "usual" over the last 30 days already contains Mira's two heavy weeks: falling asleep at 00:20 "usually", between 23:49 before the change and 00:58 after it. Two warnings could also contradict each other (a metric's own change on the 7th, the change in life on the 9th).
- In "what changed" the model blamed late-night scrolling. The planted cause is work late under a client deadline — most of Mira's screen time after 22:00 is laptop work — and it again did not mention her late dinners.

## Solutions

- The person sees a list per request computed by code; the report treats the model's reply as text, not as the source of truth.
- A proposal now gets only the findings that involve its own task.
- A habit added on the day it is already planned is a duplicate.
- After `week_balance`, the first `finish` comes back with the days still too full: move something, or keep it and say why. It moved Monday in the next run; Wednesday stayed, so it is a nudge, not a guarantee — the explanation is not checked by code yet.
- `find_room` separates fits (room left) from tight days; a big task due that day counts as a big day.
- `find_change` and the warning in `get_baseline`; a metric's own change within a week of the change in life counts as part of it, so the advice is one date.
- The causes the model names go to Week 16, where answers are checked against the planted patterns.

## What I Learned

- A list kept by code is what makes "nothing silently dropped" true. Asking the model in the prompt to report on every request was not enough; refusing `finish` was.
- The model's own summary of what it did can be wrong even when every tool call was right. The person should see what the code recorded.
- "How much a day holds" is not a constant: it depends on last night and the last week, and it changes which day is "too full" — Mira's week was normal for a rested Mira and too full for the tired one.
- A comparison window is a modelling decision. A wrong one hides exactly the change the person asks about, so code finds the change and checks the windows the model used.
- A nudge helps but does not replace a rule; whether a "why" is honest cannot be checked by a regex.

AI assistance: Claude Code wrote the loop, the day tools, the change detection and the tests from the design we agreed on (requests as a list, stop conditions, capacity by state, windows before a change); it also searched for and checked candidate papers. I chose the limits and the scenarios, picked the paper, reviewed the code and the live runs.

## Next Week

Week 15 — reliability and guardrails: limits on steps, calls, repeats, tokens and cost; an execution log of every step; the four required guardrail tests (an injected command in a note, a tool that keeps failing, a forbidden action, hitting a limit), several of which exist and need to be brought together; read the selected paper in full and map my guardrails onto its terms (integrity, complete mediation, least privilege), including an adaptive attack: a note that asks only for changes the code would allow.
