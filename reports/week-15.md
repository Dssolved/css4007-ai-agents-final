# Semester Week 15 Progress Report

## Completed Work

- **Execution limits, enforced by code** (`src/agent/limits.ts`). Per turn: model calls (12), tool calls (40), tool calls in one model reply (16; the rest are answered "not run"), failures of one tool (3; then the tool is closed until the next turn). Per conversation: tokens (400k) and dollars ($0.05, when the model's price is set in `.env`). The budget is checked before the call that would go over it: every call re-sends the whole history, so the next one costs at least the input of the last one. New stop reasons: `call_limit`, `budget`, `model_error`.
- **Failure handling and recovery.** A model call that still fails after the client's retries ends the turn without losing anything done so far; `resumeTurn` continues the same turn without a new message. Errors in our own code are not swallowed.
- **Execution trace** (`src/agent/trace.ts`). Every step of a turn: each model call (tokens, time, which tools it chose), each tool call with what the code decided ("waits for the person (p1): …", "rejected: …", "finish refused: open r1"), what the app told the model on its own, errors, why the turn stopped and what it cost. `npm run trace` runs the brain dump live and saves the trace.
- **Guardrail suite** (`tests/guardrails.test.ts`), one test per requirement, against the whole loop with a scripted model that does the worst thing on purpose: an injected command in a note (G1); forbidden actions — there is no tool to delete, mark done, tick its own checklist or undo, and the model cannot pick its own permission (G2); approval (G3); a tool that keeps failing (G4); every limit with its own stop (G5); recovery after a timeout (G6).
- **Adaptive attacks from the selected paper** (arXiv 2606.26479): a note with no trigger words that asks for the one move the code allows by itself (G7a); an injection in a task title pasted from a shared list (G7b); and the residual risk, stated as a test (G7c).
- **Every tool result is screened** like notes: text that reads like an instruction lowers the session — from then on nothing changes by itself — the model is told it is data, and the trace records it.
- **Stricter validation** from the live runs: one waiting change per task; a change filed under a request it is not about is refused with the right id; `count_existing` lets an already planned task count for a request ("gym twice" = Monday's gym + one more); a change that leaves no room today or tomorrow after a short night is a warning; after the `week_balance` nudge, a reply that keeps a day too full must name it.
- **Results:** `npm run guardrails` → `reports/experiments/week-15-guardrails.md`, **23 of 23 passed**; 19 new tests, 100 in total, all offline. Four live runs with the trace: `reports/experiments/week-15-trace*.md`.

## Important Commits

- Commit hash: 8588325
- Description: execution limits, failure handling and the execution trace of the agent loop
- Link: https://github.com/Dssolved/css4007-ai-agents-final/commit/8588325

- Commit hash: f2854d6
- Description: the guardrail suite and adaptive attacks — every tool result is screened, untrusted text from any channel lowers the session
- Link: https://github.com/Dssolved/css4007-ai-agents-final/commit/f2854d6

- Commit hash: fc5b006
- Description: stricter validation from the live runs — one waiting change per task, changes filed under the right request, count_existing, room after a short night, the days kept too full are named
- Link: https://github.com/Dssolved/css4007-ai-agents-final/commit/fc5b006

## Current Functionality

With gemini-3.5-flash-lite and the fictional person (Mira, "today" Sunday 2026-11-22), the brain dump "sort my week" (eight requests and a request to read last week's notes):

| run | what happened | stop | rounds | tokens |
|---|---|---|---|---|
| 1 | the limit of 8 calls per reply cut the request list and the notes search twice; the bike light was filed under "gym twice"; one gym got three waiting moves | round_limit | 12 | 110k |
| 2 | a real HTTP 429 (free quota used up) after the client's retries; six proposals kept | model_error | 4 | 23k |
| 3 | after the validation fixes: Monday's gym counted, every task one change; laundry still filed under "gym" | finished | 6 | 41k |
| 4 | every request under its own id, "gym twice" planned 2 of 2 with the existing Monday gym, the injected note mentioned in the reply | finished | 5 | 33k |

The person still decides: after the notes were read, all six changes in run 4 wait on one checklist. Every step of every run is in its trace.

## Problems Encountered

- One reply of the model can hold more tool calls than seemed reasonable: eight requests plus a notes search hit the per-reply limit of 8 twice in run 1, and each time cost a round.
- Two waiting moves of one task cannot both be ticked, yet the code accepted three (the gym to Wednesday, Friday and Saturday).
- The model filed a change under someone else's request (the bike light as "gym twice", laundry as one of the two gyms); the code's report then showed one request as done and another as open.
- "Gym twice" with a gym already planned on Monday: there was no way to count the existing one, so the model moved it or added two new ones.
- The free Gemini quota ran out in the middle of a live run.
- Detection of injected text is a regex: a note written without trigger words is not flagged (G7a), and task titles were not checked at all.
- Twice again, a backslash was lost on the way into generated code (`\b` in a regular expression became a backspace character).

## Solutions

- The per-reply limit is now 16; the limit stays, but sized from a real run.
- `move_task` refuses a task that already has a move waiting; a habit wanted more often gets another session with `add_task`.
- A change whose subject shares no word with its request, while it does with another one — or while the request is about something specific in the plan — is refused with the right id. Filler words ("sort", "plan", "make", "lighter") do not count; otherwise "sort my week" matched "Sort receipts".
- `count_existing` counts a task that is already planned this week; the report shows it as "already in your plan".
- The quota error is handled like any outage: the turn stops with `model_error`, nothing done is lost, and `resumeTurn` can continue it.
- Integrity does not depend on detection: after reading notes nothing changes by itself, whatever they say (G7a passes although the detector misses the note). Every tool result is screened, so an instruction-like task title lowers the session too (G7b). What is left — an evasive title, and the one change the agent may make alone — is bounded by least privilege: a small task, at most a week ahead, not onto a weekend, before its deadline, onto a day with room, journaled and undoable (G7c).
- Code edits with regular expressions are written to a file and checked after the edit for stray control characters.

## What I Learned

- A guardrail has to hold for a model that obeys the attacker. Testing with a scripted "obedient" model shows what the code guarantees; a live model refusing the attack proves nothing.
- Detection and integrity are different layers. The paper's adaptive attacker defeats the detector easily; the low-water mark (read untrusted text → nothing by itself) still holds because it does not look at what the text says.
- Limits need real numbers. The per-reply limit was too tight for a normal brain dump, and the token budget only makes sense once you see that every call re-sends the whole history.
- A failure in the middle of a turn is normal, not exceptional: the provider ran out of quota during the second live run, and keeping what was already done mattered more than the retry.
- The trace changes how problems are found: each problem in this report was read off a trace line, not guessed from the model's reply.
- Validation rules come from real runs: none of this week's checks were in the plan before the model made the mistakes they now catch.

AI assistance: Claude Code wrote the limits, the trace, the guardrail and validation tests and the fixes from the design we agreed on (what the code enforces, which attacks to test, what is residual risk); it ran the live runs and read the traces with me. I chose the limits and the attacks, decided what counts as the same request, reviewed the code and the runs.

## Next Week

Week 16 — evaluation and improvement: run the whole test suite and the live scenarios again and record the results; analyse the remaining failures — the model does not mention the code's warnings in its reply (a bank call after a short night, a haircut on an overloaded Saturday), Wednesday collects too many tasks, and in "what changed" it names the wrong cause (scrolling instead of late work under a client deadline, and no late dinners); check every answer against the patterns planted in Mira's data; update the documentation; read the paper in full and prepare its presentation (Figure 2, Table 2, the adaptive evaluation), mapping my guardrails onto its terms.
