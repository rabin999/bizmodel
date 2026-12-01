# ADR-0010 — Timers, events, markers and compensation in the case engine

Status: accepted (2 Dec 2026). Extends ADR-0001 (the deterministic single-case engine).

**Context.** The case engine ran tasks, gateways, call activities, error boundaries and
transactions. Event-based gateways failed the case, timers passed at once, loop and
multi-instance markers ran once, and messages and compensation were not run. A business model
needs deadlines ("the consultant must confirm within N days"), choices made by whatever happens
first, repetition over a list, processes that talk to each other, and undo steps. Everything must
stay deterministic (same inputs → same trace bytes) and never wait or call anything for real.

**Decision.**

1. **Case graph.** `packages/exec/src/graph.ts` reads the BPMN a second time (bpmn-moddle) and
   builds the graph the case engine walks: the upstream IR unchanged, plus timer definitions,
   message names, message catch events outside event gateways, event gateways the simulator's
   profile refuses, compensation boundaries with their handler (BPMN association),
   `isForCompensation` handlers, compensation throw / end events and the flows touching them.
   `ProcessInfo.ir` stays what the DES simulator sees (its semantics are not touched); structural
   errors about elements the case engine runs are not reported for business projects.
2. **Simulated clock.** Integer milliseconds, ISO text in the trace (`TraceStep.at`,
   `RunResult.clock`; present only when the model or scenario uses time, so older traces keep
   their bytes). Scenario `startAt` (default 2000-01-01T00:00:00Z). The clock only moves when no
   frame can run: it jumps to the earliest pending moment (timer, deadline, end of a task's
   scenario `durations`, scenario `messages` arrival); ties fire in the order armed, except that a
   task ending exactly at a deadline is in time. Durations are ISO 8601 of fixed length (weeks,
   days, hours, minutes, seconds); dates are UTC; timer cycles are refused (`E-TIMER-DEFINITION`).
   Timers take their time from the binding (`timer.duration` or `timer.date` expression), else from
   the BPMN `timeDuration` / `timeDate`; without either they fire as soon as the clock may move
   (`W-TIMER-NO-TIME`).
3. **Boundary timers** are armed when their activity starts and disarmed when it completes.
   Interrupting: the activity (with its pending instances, simulated time and called process —
   rolled back if that call is a transaction) is cancelled and its actions never run.
   Non-interrupting: the deadline's path starts and the activity goes on.
4. **Event-based gateways** arm their branches (timer and message catch events, receive tasks);
   the first to happen wins and the others are disarmed; the step carries the decision. A message
   already waiting in the mailbox wins at once. With nothing able to happen the run fails with
   `E-EVENT-NEVER-ARRIVES`, saying which message is missing (bounded: decided when nothing else
   could run). Misuse: `E-EVENTGW-NO-EVENTS`, `E-EVENTGW-BRANCH`.
5. **Standard loop**: binding `loop: { condition, maximum?, testBefore? }`; the maximum comes from
   the binding or BPMN `loopMaximum` and is required (`E-LOOP-NO-MAX`); the condition rule is
   required (`E-LOOP-CONDITION`). Each iteration is a step with `iteration` and
   `case.loopCounter`. **Multi-instance**: binding `multiInstance: { collection, as?, output? }`
   (or BPMN `loopCardinality`); one step per instance in collection order with `case.<as>` and
   `case.loopCounter`; parallel instances start together on the clock, sequential ones one after
   another; a called process runs instance by instance (one case, one shared store), so a
   parallel instance sees what the instances before it committed.
6. **Messages** connect processes by name and correlation key (processes are separate files, so
   BPMN message flows cannot cross them): senders are message throw / end events and send tasks
   (`message.name`, `correlation`, `payload`), receivers are message catch events, receive tasks
   and message start events (`message.name`, `correlation`, `outputs` over `message`). A sent
   message goes to the earliest waiting receiver with the same name and key, else starts a
   process with that message start event (a new instance, run after the earlier instances can no
   longer move), else waits in a mailbox; leftovers are listed as `undelivered`. A wait that can
   never be met fails with `E-MESSAGE-NEVER-ARRIVES` (bounded, as above). Validation warns about
   names nobody sends (`W-MESSAGE-NO-SENDER`) or receives.
7. **Compensation**: an activity with a compensation boundary records its handler when it
   completes. A compensation throw (intermediate or end, optionally `activityRef`) runs the
   recorded handlers in reverse completion order, one step each (`kind: compensation`). A failing
   transaction (binding `transaction`) first runs the handlers of its completed activities in
   reverse order, then rolls back and propagates the failure. Store changes of handlers inside a
   failing transaction are rolled back with it; handlers are for the outside world (simulated
   external calls). Scope: the activities of the process instance that throws.

**Consequences.** One interpreter covers the whole BPMN subset a business case needs, still a
single deterministic thread. Called processes that wait let the caller's other branches and other
instances move, so frames are no longer a strict stack. The case graph means two BPMN readings
(simulator profile and case profile); they share ids and the IR. Not run: timer cycles, signal,
escalation and conditional events, message boundary events, event sub-processes, compensation
inside called processes from the caller's throw.
