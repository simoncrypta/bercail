```mermaid
---
title: "A heavy job"
---
stateDiagram-v2
  s0: Not started
  s1: Asking
  s2: Joining
  s3: Killed
  s4: Waiting
  s5: Gave up
  s6: Running
  s7: Ended
  s8: Running inside another job
  [*] --> s0
  s0 --> s1: bercail heavy or asked inside a job or asked by a stray
  s1 --> s2: locks the folder
  s1 --> s3: kill -9
  s2 --> s3: kill -9
  s2 --> s4: gets a ticket
  s4 --> s5: waited too long
  s4 --> s3: kill -9
  s4 --> s6: first, slot free
  s6 --> s7: command ends
  s6 --> s3: kill -9
  s1 --> s8: shares its slot
  s8 --> s7: command ends
  s8 --> s3: kill -9
```

Arrows:
- start -> Not started
- Not started -> Asking: bercail heavy or asked inside a job or asked by a stray
- Asking -> Joining: locks the folder
- Asking -> Killed: kill -9
- Joining -> Killed: kill -9
- Joining -> Waiting: gets a ticket
- Waiting -> Gave up: waited too long
- Waiting -> Killed: kill -9
- Waiting -> Running: first, slot free
- Running -> Ended: command ends
- Running -> Killed: kill -9
- Asking -> Running inside another job: shares its slot
- Running inside another job -> Ended: command ends
- Running inside another job -> Killed: kill -9
