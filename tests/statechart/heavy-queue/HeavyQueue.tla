---------------------------- MODULE HeavyQueue ----------------------------
(* The queue for heavy local work (bercail heavy -- CMD, src/heavy.ts;
   bercail-btfjm), on the files lib/slots.sh made at 6a2ce4b7, which older
   checkouts still use. Written before the code.

   A job j is one `bercail heavy` process (its runner) and the command it runs.
   The runner locks the queue's folder, reads the highest ticket there, makes
   the file wait.TICKET.PID, locks it and lets go of the folder. Then it polls:
   under the folder lock it clears dead tickets. With legacy tickets (Spec)
   the head takes any free slot lock; LaneSpec below covers new tickets.
   After a take it removes its own wait
   file and starts the command. The slot is free once the command ends. Each
   lock is a flock, so the kernel drops it when the runner dies.

   A job may start from inside another one (tests/trace.sh runs tests/run.sh):
   it shares that job's slot, since the outer one waits for it. A stray is a
   process that only carries a job's environment: one the job left behind, or a
   terminal it opened. Nobody waits for it, and it has to queue.

   Older checkouts from before the tickets (bercail-d85tp.3) take any free
   slot without a file: the old runs here, at most MaxOld of them.

   Left out: a paused runner, which holds up the line; the time it takes the
   watcher to stop a killed runner's systemd scope, and descendants that can
   survive where there is no scope; doctor's shared probes, which can only
   make one poll find a slot busy; and a machine without flock, where nothing
   waits.

   Planted bugs, each off in the real configs: BugNoFolderLock, a runner joins
   without the folder's lock; BugSkipLine, a waiter tries for a slot without
   looking at the files ahead; BugDeadBlocks, an unlocked wait file is taken
   for a live one; BugNestedQueues, a job inside another one queues too;
   BugTrustEnv, a job shares a slot when anybody holds the one its environment
   names (lib/slots.sh's slot_held); BugOrphan, the command goes on when its
   runner is killed (lib/slots.sh's slot_run). *)
EXTENDS Naturals, FiniteSets

CONSTANTS Jobs, SlotIds, MaxOld, Crashes, GivesUp, Inside,
          BugNoFolderLock, BugSkipLine, BugDeadBlocks, BugNestedQueues, BugTrustEnv, BugOrphan

Old == 99
Ended == {"done", "gaveup", "killed"}

VARIABLES
  pc,      \* [Jobs -> {"new","asked","reading","made","waiting","running","sharing","orphan"} \cup Ended]
  outer,   \* [Jobs -> Jobs \cup {0}]: the job whose environment it carries
  stray,   \* [Jobs -> BOOLEAN]: it carries it, but the outer job does not wait for it
  folder,  \* SUBSET Jobs: who holds the folder's lock (one, without BugNoFolderLock)
  read,    \* [Jobs -> Nat]: the ticket it is about to take
  ticket,  \* [Jobs -> Nat]: its wait file, 0 when there is none
  slot,    \* [SlotIds -> Jobs \cup {0, Old}]: who holds each slot file's lock
  had,     \* [Jobs -> SlotIds \cup {0}]: the slot its environment names
  came,    \* [Jobs -> Nat]: its place in the order of arrival
  arrivals, \* how many have joined
  jumped,  \* BOOLEAN: an illegal bypass occurred
  olds,    \* 0..MaxOld: old runs so far
  lane     \* disabled for the two src/heavy.ts FIFO replays (80f0aa8888da)

vars == <<pc, outer, stray, folder, read, ticket, slot, had, came, arrivals, jumped, olds, lane>>

Init ==
  /\ lane = FALSE
  /\ pc = [j \in Jobs |-> "new"] /\ outer = [j \in Jobs |-> 0] /\ stray = [j \in Jobs |-> FALSE]
  /\ folder = {} /\ read = [j \in Jobs |-> 0] /\ ticket = [j \in Jobs |-> 0]
  /\ slot = [s \in SlotIds |-> 0] /\ had = [j \in Jobs |-> 0]
  /\ came = [j \in Jobs |-> 0] /\ arrivals = 0 /\ jumped = FALSE /\ olds = 0

Highest == LET T == {ticket[j] : j \in Jobs} IN CHOOSE t \in T : \A u \in T : u <= t
Free(j) == [s \in SlotIds |-> IF slot[s] = j THEN 0 ELSE slot[s]]
(* The wait files sort by ticket, then pid. *)
Before(i, j) == ticket[i] # 0 /\ (ticket[i] < ticket[j] \/ (ticket[i] = ticket[j] /\ i < j))
Locked(i) == pc[i] = "waiting"

(* bercail heavy from a desk or a shell. *)
Ask(j) ==
  /\ pc[j] = "new" /\ pc' = [pc EXCEPT ![j] = "asked"]
  /\ UNCHANGED <<outer, stray, folder, read, ticket, slot, had, came, arrivals, jumped, olds, lane>>

(* From inside a running job, which waits for it. *)
AskInside(j, i) ==
  /\ Inside /\ i # j /\ pc[j] = "new" /\ pc[i] = "running"
  /\ pc' = [pc EXCEPT ![j] = "asked"]
  /\ outer' = [outer EXCEPT ![j] = i] /\ had' = [had EXCEPT ![j] = had[i]]
  /\ UNCHANGED <<stray, folder, read, ticket, slot, came, arrivals, jumped, olds, lane>>

(* From something a job left behind or opened, with that job's environment. *)
AskStray(j, i) ==
  /\ Inside /\ i # j /\ pc[j] = "new" /\ pc[i] \in {"running", "done"} /\ had[i] # 0
  /\ pc' = [pc EXCEPT ![j] = "asked"]
  /\ outer' = [outer EXCEPT ![j] = i] /\ stray' = [stray EXCEPT ![j] = TRUE]
  /\ had' = [had EXCEPT ![j] = had[i]]
  /\ UNCHANGED <<folder, read, ticket, slot, came, arrivals, jumped, olds, lane>>

(* Whether the outer job runs and j is under it. *)
Shares(j) ==
  /\ outer[j] # 0
  /\ IF BugTrustEnv THEN slot[had[j]] # 0
     ELSE ~stray[j] /\ pc[outer[j]] = "running" /\ ~BugNestedQueues

Share(j) ==
  /\ pc[j] = "asked" /\ Shares(j)
  /\ pc' = [pc EXCEPT ![j] = "sharing"]
  /\ UNCHANGED <<outer, stray, folder, read, ticket, slot, had, came, arrivals, jumped, olds, lane>>

(* flock on the folder, then the highest ticket in it. *)
ReadTickets(j) ==
  /\ pc[j] = "asked" /\ ~Shares(j) /\ (folder = {} \/ BugNoFolderLock)
  /\ folder' = folder \cup {j}
  /\ read' = [read EXCEPT ![j] = Highest + 1]
  /\ pc' = [pc EXCEPT ![j] = "reading"]
  /\ UNCHANGED <<outer, stray, ticket, slot, had, came, arrivals, jumped, olds, lane>>

(* The wait file is there, and not locked yet. *)
MakeFile(j) ==
  /\ pc[j] = "reading"
  /\ ticket' = [ticket EXCEPT ![j] = read[j]]
  /\ pc' = [pc EXCEPT ![j] = "made"]
  /\ UNCHANGED <<outer, stray, folder, read, slot, had, came, arrivals, jumped, olds, lane>>

LockFile(j) ==
  /\ pc[j] = "made"
  /\ pc' = [pc EXCEPT ![j] = "waiting"] /\ folder' = folder \ {j}
  /\ read' = [read EXCEPT ![j] = 0]
  /\ arrivals' = arrivals + 1 /\ came' = [came EXCEPT ![j] = arrivals + 1]
  /\ UNCHANGED <<outer, stray, ticket, slot, had, jumped, olds, lane>>

(* A poll: a file ahead that nobody locks goes. *)
ClearDead(j, i) ==
  /\ pc[j] = "waiting" /\ Before(i, j) /\ ~Locked(i) /\ ~BugDeadBlocks
  /\ ticket' = [ticket EXCEPT ![i] = 0]
  /\ UNCHANGED <<pc, outer, stray, folder, read, slot, had, came, arrivals, jumped, olds, lane>>

Start(j, s) ==
  /\ pc[j] = "waiting" /\ ticket[j] # 0 /\ slot[s] = 0
  /\ slot' = [slot EXCEPT ![s] = j] /\ had' = [had EXCEPT ![j] = s]
  /\ ticket' = [ticket EXCEPT ![j] = 0]
  /\ pc' = [pc EXCEPT ![j] = "running"]
  /\ UNCHANGED <<outer, stray, folder, read, came, arrivals, olds>>

Take(j, s) ==
  /\ (\A i \in Jobs : ~Before(i, j)) \/ BugSkipLine
  /\ folder = {} /\ Start(j, s) /\ UNCHANGED lane
  /\ jumped' = (jumped \/ \E i \in Jobs : pc[i] = "waiting" /\ came[i] < came[j])

GiveUp(j) ==
  /\ GivesUp /\ pc[j] = "waiting"
  /\ pc' = [pc EXCEPT ![j] = "gaveup"] /\ ticket' = [ticket EXCEPT ![j] = 0]
  /\ UNCHANGED <<outer, stray, folder, read, slot, had, came, arrivals, jumped, olds, lane>>

(* The command ends, by itself or killed, once the jobs inside it have. *)
EndRun(j) ==
  /\ pc[j] \in {"running", "sharing", "orphan"}
  /\ \A k \in Jobs : outer[k] = j /\ ~stray[k] => pc[k] \in Ended
  /\ pc' = [pc EXCEPT ![j] = "done"] /\ slot' = Free(j)
  /\ UNCHANGED <<outer, stray, folder, read, ticket, had, came, arrivals, jumped, olds>>

Finish(j) == EndRun(j) /\ UNCHANGED lane

(* kill -9 on the runner. Its locks go, its wait file stays. The command it had
   started and the jobs inside it end in the same step here. *)
Kill(j) ==
  /\ Crashes /\ pc[j] \in {"asked", "reading", "made", "waiting", "running"}
  /\ LET cut == IF pc[j] = "running" /\ BugOrphan THEN "orphan" ELSE "killed" IN
     pc' = [k \in Jobs |-> IF k = j THEN cut
                           ELSE IF pc[k] = "sharing" /\ outer[k] = j /\ ~BugOrphan THEN "killed" ELSE pc[k]]
  /\ folder' = folder \ {j} /\ slot' = Free(j) /\ read' = [read EXCEPT ![j] = 0]
  /\ UNCHANGED <<outer, stray, ticket, had, came, arrivals, jumped, olds, lane>>

(* A run from a checkout without tickets. *)
OldTakes(s) ==
  /\ olds < MaxOld /\ slot[s] = 0
  /\ slot' = [slot EXCEPT ![s] = Old] /\ olds' = olds + 1
  /\ UNCHANGED <<pc, outer, stray, folder, read, ticket, had, came, arrivals, jumped, lane>>

OldEnds(s) ==
  /\ slot[s] = Old /\ slot' = [slot EXCEPT ![s] = 0]
  /\ UNCHANGED <<pc, outer, stray, folder, read, ticket, had, came, arrivals, jumped, olds, lane>>

(* Every job ended: nothing left to do. *)
Rest == /\ \A j \in Jobs : pc[j] \in Ended \cup {"new"}
        /\ UNCHANGED vars

Poll(j) == (\E i \in Jobs : ClearDead(j, i)) \/ (\E s \in SlotIds : Take(j, s))

Next ==
  \/ \E j \in Jobs :
       \/ Ask(j) \/ Share(j) \/ ReadTickets(j) \/ MakeFile(j) \/ LockFile(j)
       \/ GiveUp(j) \/ Finish(j) \/ Kill(j)
       \/ \E i \in Jobs : AskInside(j, i) \/ AskStray(j, i) \/ ClearDead(j, i)
       \/ \E s \in SlotIds : Take(j, s)
  \/ \E s \in SlotIds : OldTakes(s) \/ OldEnds(s)
  \/ Rest

(* A runner keeps polling, and every command ends. *)
Fairness ==
  /\ \A j \in Jobs :
       /\ WF_vars(Share(j)) /\ SF_vars(ReadTickets(j)) /\ WF_vars(MakeFile(j)) /\ WF_vars(LockFile(j))
       /\ SF_vars(Poll(j)) /\ WF_vars(Finish(j))
  /\ \A s \in SlotIds : WF_vars(OldEnds(s))

Spec == Init /\ [][Next]_vars /\ Fairness

----------------------------------------------------------------------------
(* "No heavy job runs outside the queue": a job that runs holds a slot, or
   runs inside one that does. *)
NoneOutside ==
  \A j \in Jobs :
    /\ pc[j] = "running" => \E s \in SlotIds : slot[s] = j
    /\ pc[j] = "sharing" => ~stray[j] /\ \E s \in SlotIds : slot[s] = outer[j]
    /\ pc[j] # "orphan"

(* FIFO in Spec. In LaneSpec only eligible shorts can go ahead. *)
InOrder == ~jumped

(* "A job never loses its place": the file of a live waiter stays. *)
KeepsPlace == \A j \in Jobs : pc[j] = "waiting" => ticket[j] # 0

(* "A slot is free once its job ended, however it ended." *)
SlotFreed == \A s \in SlotIds : slot[s] \in Jobs => pc[slot[s]] = "running"

(* "Every job gets its turn", unless it gave up or was killed: a dead one
   ahead or a job inside another never holds up the line for good. *)
EveryJobEnds == \A j \in Jobs : pc[j] = "asked" ~> pc[j] \in Ended

(* src/heavy.ts poll: start after the live files are sorted under the lock.
   1 and 2 are long (2 may be legacy); 3 and 4 short. Both can return at
   the tail forever. No GiveUp or Kill. A tick crosses the 30s boundary. *)
N == Cardinality(SlotIds)
Short == {3, 4}
LaneStart(bug) ==
  /\ lane \in {[legacy |-> l, fast |-> 0, spent |-> {}, bug |-> bug] : l \in {0, 2}}
  /\ pc = [j \in Jobs |-> "waiting"] /\ ticket = [j \in Jobs |-> j] /\ came = ticket
  /\ arrivals = Cardinality(Jobs) /\ jumped = FALSE /\ olds = 0
  /\ folder = {} /\ outer = [j \in Jobs |-> 0] /\ stray = [j \in Jobs |-> FALSE]
  /\ read = outer /\ had = outer /\ slot = [s \in SlotIds |-> 0]

Head(h) == Locked(h) /\ (\A i \in Jobs : ~Before(i, h))
Priority(j) ==
  /\ N > 1 /\ j \in Short /\ Locked(j) /\ lane.fast = 0
  /\ \A i \in Jobs : Before(i, j) => i # lane.legacy /\ i \notin Short
Reserve(j) == Priority(j) /\ slot[N] = 0
Pass(j,h) == Priority(j) /\ j # h /\ slot[N] \in Short /\ (h \notin lane.spent \/ lane.bug = "twice")
Ordinary(s,h) == (s < N \/ N = 1 \/ h = lane.legacy) /\ (\A r \in SlotIds : r < s => slot[r] # 0)

LaneTake(j,s) ==
  /\ Locked(j) /\ slot[s] = 0
  /\ \E h \in Jobs :
    /\ Head(h)
    /\ \/ Reserve(j) /\ s = N
       \/ Ordinary(s,h) /\ (Pass(j,h) \/ (j = h /\ ~Reserve(h) /\ ~(\E k \in Short : Pass(k,h))))
    /\ Start(j,s)
    /\ lane' = [lane EXCEPT !.fast = IF j # h \/ Reserve(j) THEN j ELSE @,
                            !.spent = IF j # h /\ s < N THEN @ \cup {h} ELSE @]
    /\ jumped' = (jumped \/ (j # h /\ (N = 1 \/ j \notin Short \/ lane.fast # 0
                 \/ (s < N /\ (h \in lane.spent \/ slot[N] \notin Short))
                 \/ (\E i \in Jobs : Locked(i) /\ came[i] < came[j] /\ (i = lane.legacy \/ i \in Short)))))

LaneFinish(j) == EndRun(j) /\ lane' = [lane EXCEPT !.fast = IF @ = j /\ lane.bug # "stuck" THEN 0 ELSE @]
Expire == /\ lane.fast # 0 /\ pc[lane.fast] = "running" /\ lane' = [lane EXCEPT !.fast = 0]
          /\ UNCHANGED <<pc, outer, stray, folder, read, ticket, slot, had, came, arrivals, jumped, olds>>
Return(j) == /\ pc[j] = "done" /\ (j = 4 \/ ~Locked(4))
          /\ pc' = [pc EXCEPT ![j] = "waiting"] /\ ticket' = [ticket EXCEPT ![j] = j]
          /\ UNCHANGED <<outer, stray, folder, read, slot, had, came, arrivals, jumped, olds, lane>>
LanePoll(j) == \E s \in SlotIds : LaneTake(j,s)
LaneNext == (\E j \in Short : Return(j)) \/ Expire \/ Rest \/ (\E j \in Jobs : LanePoll(j) \/ LaneFinish(j))
LaneFair == WF_vars(Expire) /\ (\A j \in Jobs : SF_vars(LanePoll(j)) /\ WF_vars(LaneFinish(j)))
LaneSpec == LaneStart("ok") /\ [][LaneNext]_vars /\ LaneFair
SecondSpec == LaneStart("twice") /\ [][LaneNext]_vars /\ LaneFair
StuckSpec == LaneStart("stuck") /\ [][LaneNext]_vars /\ LaneFair

(* No departed holder may keep the reserve stuck. *)
Ready == lane.fast = 0 \/ pc[lane.fast] = "running"
(* A long job gets its turn even if new shorts keep coming. *)
Starts == \A j \in Jobs : Locked(j) ~> pc[j] = "running"
(* Each holder consumes one fixed share, never an extra share on expiry. *)
Capacity == LET busy == Cardinality({j \in Jobs : pc[j] = "running"}) IN
            busy <= N /\ busy * (100 \div N) <= 100
=============================================================================
